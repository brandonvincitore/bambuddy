import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { createModelViewport, type ModelView } from './modelViewport';
import { disposeModel, parseModelPreview } from './modelPreviewGeometry';
import './modelViewer.css';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import JSZip from 'jszip';
import { Loader2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { getAuthToken } from '../api/client';
import type { StepWorkerMesh, StepWorkerResponse } from '../workers/stepPreview.worker';

// STEP triangulation runs in a dedicated worker (#2976): OpenCascade-as-WASM
// takes seconds on a real assembly and its embind glue needs an eval-relaxed
// CSP that only the worker's own script response carries (see the worker
// file and security_headers_middleware in backend/app/main.py). The worker —
// and with it the ~7 MB wasm — loads on the first STEP preview and is then
// kept warm for the page's lifetime.
let stepWorker: Worker | null = null;
let stepRequestId = 0;
const stepPendingRequests = new Map<
  number,
  { resolve: (meshes: StepWorkerMesh[]) => void; reject: (err: Error) => void }
>();

function failAllStepRequests(message: string): void {
  for (const pending of stepPendingRequests.values()) {
    pending.reject(new Error(message));
  }
  stepPendingRequests.clear();
}

function getStepWorker(): Worker {
  if (!stepWorker) {
    const worker = new Worker(new URL('../workers/stepPreview.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<StepWorkerResponse>) => {
      const pending = stepPendingRequests.get(event.data.id);
      if (!pending) return;
      stepPendingRequests.delete(event.data.id);
      if (event.data.ok) {
        pending.resolve(event.data.meshes);
      } else {
        pending.reject(new Error(event.data.reason));
      }
    };
    // A crashed or unloadable worker is dropped so the next preview attempt
    // starts a fresh one instead of reusing a dead instance.
    worker.onerror = () => {
      failAllStepRequests('error');
      worker.terminate();
      if (stepWorker === worker) stepWorker = null;
    };
    stepWorker = worker;
  }
  return stepWorker;
}

function parseStepInWorker(buffer: ArrayBuffer): Promise<StepWorkerMesh[]> {
  return new Promise((resolve, reject) => {
    const id = ++stepRequestId;
    stepPendingRequests.set(id, { resolve, reject });
    getStepWorker().postMessage({ id, buffer }, [buffer]);
  });
}

interface BuildVolume {
  x: number;
  y: number;
  z: number;
}

// Module-level so the default keeps its identity: an inline default object is
// new on every render and, as an effect dependency, would rebuild the whole
// scene each time the component re-renders.
const DEFAULT_BUILD_VOLUME: BuildVolume = { x: 256, y: 256, z: 256 };

interface ModelViewerProps {
  url: string;
  fileType?: string;
  buildVolume?: BuildVolume;
  filamentColors?: string[];
  selectedPlateId?: number | null;
  className?: string;
  /** Called once with a 256px PNG of the first render — used by the file
   * manager to persist a thumbnail for formats the server cannot render
   * itself (STEP, #2976). */
  onSnapshot?: (blob: Blob) => void;
  /** Switch from the poster only after a real frame. */
  onReady?: () => void;
  /** Keep the poster for files without a mesh or devices without WebGL. */
  onUnavailable?: () => void;
}

// Triangulated STEP shape as posted back by the step preview worker.
type StepMeshData = StepWorkerMesh;

interface MeshData {
  vertices: number[];
  triangles: number[];
  componentTransform?: THREE.Matrix4;
  extruder: number; // Per-mesh extruder index for coloring
}

interface ObjectData {
  id: string;
  meshes: MeshData[];
  defaultExtruder: number; // Default extruder for object (used if mesh doesn't have specific one)
  plateId?: number | null;
}

interface BuildItem {
  objectId: string;
  transform: THREE.Matrix4;
  extruder?: number; // Can override object's extruder
  plateId?: number | null;
}

interface Parsed3MFData {
  objects: Map<string, ObjectData>;
  buildItems: BuildItem[];
  plateBounds: Map<number, { minX: number; minY: number; maxX: number; maxY: number }>;
  plateOffsets: Map<number, { offsetX: number; offsetY: number }>;
}

// Yield to the browser event loop so the main thread can repaint, process
// user input (especially the modal's close button), and avoid the
// "page unresponsive" dialog while we crunch through large 3MFs in
// straight-line JS. setTimeout(_, 0) is sufficient — we don't need rAF
// here, the goal is just to surrender control so queued tasks run.
function nextTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Yield once per N iterations of a hot loop. Picked so each batch is
// ~5-10 ms of work on a typical desktop — fine-grained enough to keep
// frames flowing, coarse enough not to drown the loop in setTimeout
// dispatch overhead. Adjust if profiling shows otherwise.
const YIELD_EVERY_N_VERTICES = 20000;
const YIELD_EVERY_N_TRIANGLES = 20000;

// Parse 3MF transform - keep in 3MF coordinate space (Z-up)
function parseTransform3MF(transformStr: string | null): THREE.Matrix4 {
  const matrix = new THREE.Matrix4();
  if (!transformStr) {
    return matrix; // Identity matrix
  }

  // 3MF stores an affine transform for row vectors. Transpose its linear
  // part for Three.js column vectors and put the translation in column four.
  const values = transformStr.trim().split(/\s+/).map(parseFloat);
  if (values.length >= 12) {
    matrix.set(
      values[0], values[3], values[6], values[9],
      values[1], values[4], values[7], values[10],
      values[2], values[5], values[8], values[11],
      0, 0, 0, 1
    );
  }
  return matrix;
}

async function parseMeshFromDoc(doc: Document, defaultExtruder: number = 0): Promise<MeshData[]> {
  const meshes: MeshData[] = [];
  const meshElements = doc.getElementsByTagName('mesh');

  for (let j = 0; j < meshElements.length; j++) {
    const meshEl = meshElements[j];
    const vertices: number[] = [];
    const triangles: number[] = [];

    const vertexElements = meshEl.getElementsByTagName('vertex');
    for (let k = 0; k < vertexElements.length; k++) {
      const v = vertexElements[k];
      vertices.push(
        parseFloat(v.getAttribute('x') || '0'),
        parseFloat(v.getAttribute('y') || '0'),
        parseFloat(v.getAttribute('z') || '0')
      );
      if (k > 0 && k % YIELD_EVERY_N_VERTICES === 0) {
        await nextTick();
      }
    }

    const triangleElements = meshEl.getElementsByTagName('triangle');
    for (let k = 0; k < triangleElements.length; k++) {
      const t = triangleElements[k];
      triangles.push(
        parseInt(t.getAttribute('v1') || '0'),
        parseInt(t.getAttribute('v2') || '0'),
        parseInt(t.getAttribute('v3') || '0')
      );
      if (k > 0 && k % YIELD_EVERY_N_TRIANGLES === 0) {
        await nextTick();
      }
    }

    if (vertices.length > 0 && triangles.length > 0) {
      meshes.push({ vertices, triangles, extruder: defaultExtruder });
    }
  }
  return meshes;
}

function parsePlateIdFromAttributes(element: Element): number | null {
  const plateAttribute = Array.from(element.attributes).find((attr) => {
    const name = attr.name.toLowerCase();
    return (
      name === 'plate_id' ||
      name === 'plater_id' ||
      name === 'plateid' ||
      name === 'platerid' ||
      name.endsWith(':plate_id') ||
      name.endsWith(':plater_id')
    );
  });

  if (!plateAttribute?.value) return null;
  const parsed = Number.parseInt(plateAttribute.value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

async function parse3MF(arrayBuffer: ArrayBuffer): Promise<Parsed3MFData> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(arrayBuffer);
  } catch {
    throw new Error('Unsupported file format');
  }
  const objects = new Map<string, ObjectData>();
  const buildItems: BuildItem[] = [];
  const plateBounds = new Map<number, { minX: number; minY: number; maxX: number; maxY: number }>();
  const plateOffsets = new Map<number, { offsetX: number; offsetY: number }>();
  const parser = new DOMParser();

  // Helper to load and parse a model file from the zip
  async function loadModelFile(path: string): Promise<Document | null> {
    // Normalize path (remove leading slash)
    const normalizedPath = path.startsWith('/') ? path.slice(1) : path;
    const file = zip.files[normalizedPath];
    if (!file) return null;
    const content = await file.async('string');
    return parser.parseFromString(content, 'application/xml');
  }

  // Parse model_settings.config to get extruder assignments
  // Maps: object ID -> default extruder, and (object ID, part ID) -> part-specific extruder
  const extruderMapById = new Map<string, number>();
  const partExtruderMap = new Map<string, number>(); // Key: "objectId:partId"
  const objectNameById = new Map<string, string>();
  const plateAssignmentsByObjectId = new Map<string, number>();
  const modelSettingsFile = zip.files['Metadata/model_settings.config'];
  if (modelSettingsFile) {
    try {
      const content = await modelSettingsFile.async('string');
      const doc = parser.parseFromString(content, 'application/xml');
      const objectElements = doc.getElementsByTagName('object');
      for (let i = 0; i < objectElements.length; i++) {
        const objEl = objectElements[i];
        const objectId = objEl.getAttribute('id');
        if (!objectId) continue;

        // Find object-level extruder + name
        const directMetadata = Array.from(objEl.children).filter(
          (el) => el.tagName === 'metadata' && el.getAttribute('key') === 'extruder'
        );
        if (directMetadata.length > 0) {
          const extruderVal = directMetadata[0].getAttribute('value');
          if (extruderVal) {
            extruderMapById.set(objectId, Math.max(0, parseInt(extruderVal, 10) - 1));
          }
        }

        const nameMetadata = Array.from(objEl.children).find(
          (el) => el.tagName === 'metadata' && el.getAttribute('key') === 'name'
        );
        const objectName = nameMetadata?.getAttribute('value');
        if (objectName) {
          objectNameById.set(objectId, objectName);
        }

        // Find part-level extruders
        const partElements = objEl.getElementsByTagName('part');
        for (let j = 0; j < partElements.length; j++) {
          const partEl = partElements[j];
          const partId = partEl.getAttribute('id');
          if (!partId) continue;

          // Look for extruder in part's direct children
          const partMetadata = Array.from(partEl.children).filter(
            (el) => el.tagName === 'metadata' && el.getAttribute('key') === 'extruder'
          );
          if (partMetadata.length > 0) {
            const extruderVal = partMetadata[0].getAttribute('value');
            if (extruderVal) {
              partExtruderMap.set(`${objectId}:${partId}`, Math.max(0, parseInt(extruderVal, 10) - 1));
            }
          }
        }
      }

      // Parse plate -> object assignments
      const plateElements = doc.getElementsByTagName('plate');
      for (let i = 0; i < plateElements.length; i++) {
        const plateEl = plateElements[i];
        let plateId: number | null = null;
        const metadataElements = plateEl.getElementsByTagName('metadata');
        let plateOffsetX = 0;
        let plateOffsetY = 0;
        for (let j = 0; j < metadataElements.length; j++) {
          const metaEl = metadataElements[j];
          const key = metaEl.getAttribute('key');
          if (key === 'plater_id' || key === 'plate_id') {
            const value = metaEl.getAttribute('value');
            if (value) {
              const parsed = Number.parseInt(value, 10);
              if (Number.isFinite(parsed)) {
                plateId = parsed;
              }
            }
          } else if (key === 'pos_x') {
            const value = metaEl.getAttribute('value');
            const parsed = value ? Number.parseFloat(value) : Number.NaN;
            if (Number.isFinite(parsed)) {
              plateOffsetX = parsed;
            }
          } else if (key === 'pos_y') {
            const value = metaEl.getAttribute('value');
            const parsed = value ? Number.parseFloat(value) : Number.NaN;
            if (Number.isFinite(parsed)) {
              plateOffsetY = parsed;
            }
          }
        }
        if (plateId == null) continue;
        if (plateOffsetX !== 0 || plateOffsetY !== 0) {
          plateOffsets.set(plateId, { offsetX: plateOffsetX, offsetY: plateOffsetY });
        }

        const modelInstances = plateEl.getElementsByTagName('model_instance');
        for (let j = 0; j < modelInstances.length; j++) {
          const instanceEl = modelInstances[j];
          const instanceMetadata = instanceEl.getElementsByTagName('metadata');
          for (let k = 0; k < instanceMetadata.length; k++) {
            const metaEl = instanceMetadata[k];
            if (metaEl.getAttribute('key') === 'object_id') {
              const value = metaEl.getAttribute('value');
              if (value) {
                plateAssignmentsByObjectId.set(value, plateId);
              }
            }
          }
        }
      }
    } catch {
      // Silently ignore model_settings.config parsing errors
    }
  }

  // Parse plate_*.json for plate assignments by object name (source-only / unsliced files)
  const plateAssignmentsByName = new Map<string, number>();
  const plateJsonNames = Object.keys(zip.files).filter(
    (name) => name.startsWith('Metadata/plate_') && name.endsWith('.json')
  );
  for (const name of plateJsonNames) {
    const match = name.match(/^Metadata\/plate_(\d+)\.json$/);
    if (!match) continue;
    const plateIndex = Number.parseInt(match[1], 10);
    if (!Number.isFinite(plateIndex)) continue;
    try {
      const payload = await zip.files[name].async('string');
      const json = JSON.parse(payload) as { bbox_objects?: Array<{ name?: string }>; bbox_all?: number[] };
      const objectsList = json.bbox_objects ?? [];
      for (const entry of objectsList) {
        if (entry?.name) {
          plateAssignmentsByName.set(entry.name, plateIndex);
        }
      }
      if (Array.isArray(json.bbox_all) && json.bbox_all.length >= 4) {
        const [minX, minY, maxX, maxY] = json.bbox_all;
        if ([minX, minY, maxX, maxY].every((value) => Number.isFinite(value))) {
          plateBounds.set(plateIndex, { minX, minY, maxX, maxY });
        }
      }
    } catch {
      // Ignore plate json parsing errors
    }
  }

  // Find the main 3D model file
  const mainModelPath = Object.keys(zip.files).find(
    (name) => name === '3D/3dmodel.model' || name.endsWith('/3dmodel.model')
  );

  if (!mainModelPath) {
    // Fallback: try to find any .model file
    const anyModelPath = Object.keys(zip.files).find((name) => name.endsWith('.model'));
    if (anyModelPath) {
      const doc = await loadModelFile(anyModelPath);
      if (doc) {
        const meshes = await parseMeshFromDoc(doc, 0);
        if (meshes.length > 0) {
          objects.set('1', { id: '1', meshes, defaultExtruder: 0 });
        }
      }
    }
    return { objects, buildItems, plateBounds, plateOffsets };
  }

  const mainDoc = await loadModelFile(mainModelPath);
  if (!mainDoc) return { objects, buildItems, plateBounds, plateOffsets };

  // Parse objects - Bambu Studio uses components to reference external files
  const objectElements = mainDoc.getElementsByTagName('object');
  for (let i = 0; i < objectElements.length; i++) {
    // Yield once per top-level object so the modal stays interactive
    // throughout the parse (#1412). Inner vertex/triangle/component
    // loops yield on their own. See nextTick() comment near the top.
    if (i > 0) {
      await nextTick();
    }
    const objEl = objectElements[i];
    const objectId = objEl.getAttribute('id');
    if (!objectId) continue;

    const objectPlateId = parsePlateIdFromAttributes(objEl) ?? plateAssignmentsByObjectId.get(objectId) ?? null;

    // Get default extruder from model_settings.config map, falling back to attribute or default
    let defaultExtruder = extruderMapById.get(objectId) ?? -1;
    if (defaultExtruder < 0) {
      const extruderAttr = objEl.getAttribute('p:extruder') || objEl.getAttributeNS('http://schemas.microsoft.com/3dmanufacturing/production/2015/06', 'extruder') || '1';
      defaultExtruder = Math.max(0, parseInt(extruderAttr, 10) - 1);
    }

    const meshes: MeshData[] = [];

    // Check for direct mesh in this object
    const objMeshElements = objEl.getElementsByTagName('mesh');
    for (let j = 0; j < objMeshElements.length; j++) {
      const meshEl = objMeshElements[j];
      const vertices: number[] = [];
      const triangles: number[] = [];

      const vertexElements = meshEl.getElementsByTagName('vertex');
      for (let k = 0; k < vertexElements.length; k++) {
        const v = vertexElements[k];
        vertices.push(
          parseFloat(v.getAttribute('x') || '0'),
          parseFloat(v.getAttribute('y') || '0'),
          parseFloat(v.getAttribute('z') || '0')
        );
        if (k > 0 && k % YIELD_EVERY_N_VERTICES === 0) {
          await nextTick();
        }
      }

      const triangleElements = meshEl.getElementsByTagName('triangle');
      for (let k = 0; k < triangleElements.length; k++) {
        const t = triangleElements[k];
        triangles.push(
          parseInt(t.getAttribute('v1') || '0'),
          parseInt(t.getAttribute('v2') || '0'),
          parseInt(t.getAttribute('v3') || '0')
        );
        if (k > 0 && k % YIELD_EVERY_N_TRIANGLES === 0) {
          await nextTick();
        }
      }

      if (vertices.length > 0 && triangles.length > 0) {
        meshes.push({ vertices, triangles, extruder: defaultExtruder });
      }
    }

    // Check for component references (Bambu Studio style)
    const componentElements = objEl.getElementsByTagName('component');
    for (let j = 0; j < componentElements.length; j++) {
      // Yield before each component — each one triggers another async file
      // load + DOM parse + vertex/triangle iteration. Multi-color "parted"
      // statues from MakerWorld can have dozens of components; without
      // this yield the whole chain runs as one long synchronous burst
      // between awaits and freezes the modal close button (#1412).
      await nextTick();
      const compEl = componentElements[j];
      // p:path attribute contains the external file reference
      const extPath = compEl.getAttribute('p:path') || compEl.getAttributeNS('http://schemas.microsoft.com/3dmanufacturing/production/2015/06', 'path');
      // objectid in component corresponds to part id in model_settings
      const compObjectId = compEl.getAttribute('objectid');

      if (extPath) {
        const extDoc = await loadModelFile(extPath);
        if (extDoc) {
          // Look up per-part extruder, falling back to object's default
          const partKey = compObjectId ? `${objectId}:${compObjectId}` : null;
          const compExtruder = partKey ? (partExtruderMap.get(partKey) ?? defaultExtruder) : defaultExtruder;

          const extMeshes = await parseMeshFromDoc(extDoc, compExtruder);

          const componentTransform = parseTransform3MF(compEl.getAttribute('transform'));
          for (const mesh of extMeshes) {
            meshes.push({ ...mesh, componentTransform });
          }
        }
      }
    }

    if (meshes.length > 0) {
      objects.set(objectId, { id: objectId, meshes, defaultExtruder, plateId: objectPlateId });
    }
  }

  // Parse build items (placement on build plate)
  const buildElements = mainDoc.getElementsByTagName('build');
  if (buildElements.length > 0) {
    const itemElements = buildElements[0].getElementsByTagName('item');
    for (let i = 0; i < itemElements.length; i++) {
      const itemEl = itemElements[i];
      const objectId = itemEl.getAttribute('objectid');
      if (!objectId) continue;

      const transform = parseTransform3MF(itemEl.getAttribute('transform'));
      const itemPlateId = parsePlateIdFromAttributes(itemEl);
      const objectPlateId = objects.get(objectId)?.plateId ?? null;
      const objectName = objectNameById.get(objectId);
      const namePlateId = objectName ? plateAssignmentsByName.get(objectName) ?? null : null;
      buildItems.push({ objectId, transform, plateId: itemPlateId ?? objectPlateId ?? namePlateId ?? null });
    }
  }

  return { objects, buildItems, plateBounds, plateOffsets };
}

function createGeometryFromMesh(mesh: MeshData, buildTransform?: THREE.Matrix4): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const transform = new THREE.Matrix4();
  if (buildTransform) transform.copy(buildTransform);
  if (mesh.componentTransform) transform.multiply(mesh.componentTransform);

  const positions = new Float32Array(mesh.vertices.length);
  const vertex = new THREE.Vector3();
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    vertex.fromArray(mesh.vertices, i).applyMatrix4(transform);
    // Rotate -90° about X: printer +Z is up and printer +Y points away.
    positions[i] = vertex.x;
    positions[i + 1] = vertex.z;
    positions[i + 2] = -vertex.y;
  }

  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(mesh.triangles);
  // The instance transform is baked into the vertices, so Three.js cannot
  // switch front-face winding itself for a mirrored build item or component.
  if (transform.determinant() < 0) {
    const index = geometry.getIndex()!;
    for (let i = 0; i < index.count; i += 3) {
      const second = index.getX(i + 1);
      index.setX(i + 1, index.getX(i + 2));
      index.setX(i + 2, second);
    }
  }

  // Compute normals
  geometry.computeVertexNormals();

  return geometry;
}

function buildModelGroup(
  parsedData: Parsed3MFData,
  selectedPlateId: number | null,
  filamentColors?: string[],
): THREE.Group {
  const { objects, buildItems } = parsedData;
  const group = new THREE.Group();

  // Create materials for each extruder color
  const getMaterial = (extruder: number): THREE.MeshStandardMaterial => {
    const defaultColor = '#00ae42';
    const colorStr = filamentColors?.[extruder] || defaultColor;
    // Convert hex color string to THREE.js color
    const color = new THREE.Color(colorStr);
    // Matte plastic against the scene's environment map. Phong lit only by
    // direct lights gave every same-facing surface an identical colour, which
    // is what flattened models into silhouettes. Roughness is high because
    // FDM prints are not glossy, but not 1.0 -- a little specular is what
    // makes layer-scale surface detail legible.
    return new THREE.MeshStandardMaterial({
      color,
      roughness: 0.62,
      metalness: 0.0,
      envMapIntensity: 0.55,
      flatShading: false,
    });
  };

  // Group geometries by extruder index (using per-mesh extruder)
  const geometriesByExtruder = new Map<number, THREE.BufferGeometry[]>();

  const hasPlateAssignments = buildItems.some((item) => item.plateId != null);
  const plateFilteredItems = selectedPlateId == null || !hasPlateAssignments
    ? buildItems
    : buildItems.filter((item) => item.plateId === selectedPlateId);
  const activeBuildItems = plateFilteredItems.length > 0 ? plateFilteredItems : buildItems;

  // If we have build items, use them for positioning
  if (activeBuildItems.length > 0) {
    for (const item of activeBuildItems) {
      const objectData = objects.get(item.objectId);
      if (!objectData) continue;

      for (const meshData of objectData.meshes) {
        // Use mesh's extruder, or item override, or object default
        const extruder = item.extruder ?? meshData.extruder;

        const geometry = createGeometryFromMesh(meshData, item.transform);

        if (!geometriesByExtruder.has(extruder)) {
          geometriesByExtruder.set(extruder, []);
        }
        geometriesByExtruder.get(extruder)!.push(geometry);
      }
    }
  } else {
    // Fallback: just add all objects without transforms
    for (const objectData of objects.values()) {
      for (const meshData of objectData.meshes) {
        // Use per-mesh extruder
        const extruder = meshData.extruder;
        const geometry = createGeometryFromMesh(meshData);
        if (!geometriesByExtruder.has(extruder)) {
          geometriesByExtruder.set(extruder, []);
        }
        geometriesByExtruder.get(extruder)!.push(geometry);
      }
    }
  }

  // Create meshes for each extruder group
  for (const [extruder, geometries] of geometriesByExtruder) {
    if (geometries.length === 0) continue;

    const mergedGeometry = geometries.length === 1
      ? geometries[0]
      : mergeGeometries(geometries, false);

    if (mergedGeometry) {
      const material = getMaterial(extruder);
      const mesh = new THREE.Mesh(mergedGeometry, material);
      mesh.castShadow = true;
      group.add(mesh);
    }

    // Dispose individual geometries if merged
    if (geometries.length > 1) {
      for (const geom of geometries) {
        geom.dispose();
      }
    }
  }

  return group;
}

// One mesh per STEP shape so per-part colours survive; parts without a colour
// fall back to the same filament colour the STL path uses.
function buildStepGroup(meshes: StepMeshData[], filamentColors?: string[]): THREE.Group {
  const group = new THREE.Group();
  const fallback = filamentColors?.[0] || '#00ae42';
  for (const meshData of meshes) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(meshData.positions, 3));
    if (meshData.normals) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(meshData.normals, 3));
    }
    if (meshData.indices) {
      geometry.setIndex(new THREE.BufferAttribute(meshData.indices, 1));
    }
    if (!meshData.normals) {
      geometry.computeVertexNormals();
    }
    // STEP is Z-up like STL; three.js is Y-up.
    geometry.rotateX(-Math.PI / 2);
    const color = meshData.color
      ? new THREE.Color(meshData.color[0], meshData.color[1], meshData.color[2])
      : new THREE.Color(fallback);
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.62,
      metalness: 0.0,
      envMapIntensity: 0.55,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    group.add(mesh);
  }
  return group;
}

// Isolate each request's geometry, controls and first-frame callbacks. A
// late response must never replace the new model when switching plates.
export function ModelViewer(props: ModelViewerProps) {
  const type = (props.fileType || props.url.split('?')[0].split('.').pop() || '').toLowerCase();
  return <ModelScene key={`${type}:${props.url}`} {...props} fileType={type === 'gcode.3mf' ? '3mf' : type} />;
}

function ModelScene({
  url,
  fileType,
  buildVolume = DEFAULT_BUILD_VOLUME,
  filamentColors,
  selectedPlateId = null,
  className = '',
  onSnapshot,
  onReady,
  onUnavailable,
}: ModelViewerProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const viewportRef = useRef<ReturnType<typeof createModelViewport> | null>(null);
  const [view, setView] = useState<ModelView | null>('angle');
  const preview = fileType === 'glb';
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const shadowCatcherRef = useRef<THREE.Mesh | null>(null);
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const plateRef = useRef<THREE.Mesh | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  // A stable bed: the default prop is a new object on every render, and the
  // bed may arrive after the model (#3813). The scene is built with the bed of
  // the moment and the bed effect below resizes it in place.
  const volumeKey = `${buildVolume.x}x${buildVolume.y}x${buildVolume.z}`;
  const volume = useMemo(
    () => ({ x: buildVolume.x, y: buildVolume.y, z: buildVolume.z }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [volumeKey],
  );
  const builtVolumeRef = useRef<BuildVolume | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [parsedData, setParsedData] = useState<Parsed3MFData | null>(null);
  const [stlGeometry, setStlGeometry] = useState<THREE.BufferGeometry | null>(null);
  const [stepMeshes, setStepMeshes] = useState<StepMeshData[] | null>(null);
  // Seconds spent converting a STEP file. A large export can take over a
  // minute in the OpenCascade worker, and a bare spinner for that long reads
  // as "nothing is happening" - so STEP loads say what they are doing and
  // show that time is passing.
  const [stepLoadSeconds, setStepLoadSeconds] = useState(0);
  const isStepFile = fileType === 'step' || fileType === 'stp';
  useEffect(() => {
    if (!loading || !isStepFile) return;
    setStepLoadSeconds(0);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setStepLoadSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [loading, isStepFile]);
  // Parent updates (e.g. fresh print status) must not reload the model.
  const callbacks = useRef({ onSnapshot, onReady, onUnavailable });
  useEffect(() => {
    callbacks.current = { onSnapshot, onReady, onUnavailable };
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const controller = new AbortController();
    const { signal } = controller;
    function fail(message: string) {
      if (signal.aborted) return;
      controller.abort();
      setError(message);
      setLoading(false);
      callbacks.current.onUnavailable?.();
    }

    const scene = new THREE.Scene();
    if (!preview) scene.background = new THREE.Color(0x1a1a1a);
    const failed = t('modelViewer.errors.failedToLoad');
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: preview });
    } catch {
      fail(failed);
      return;
    }
    sceneRef.current = scene;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, preview ? 1.5 : 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    renderer.shadowMap.enabled = !preview;
    // The shadow is static while the camera moves. Only a new plate or
    // geometry needs to refresh it.
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const viewport = createModelViewport({
      container, scene, renderer, preview,
      label: `${t('modelViewer.tabs.model')}. ${t('modelViewer.gestureHint')}`,
      onViewChange: setView,
      onError: () => fail(failed),
      onFirstFrame() {
        if (signal.aborted) return;
        setLoading(false);
        callbacks.current.onReady?.();
        // Capture immediately after drawing. No preserveDrawingBuffer or
        // extra render is needed for the STEP thumbnail (#2976).
        if (!callbacks.current.onSnapshot) return;
        try {
          const source = renderer.domElement;
          const size = 256;
          const side = Math.min(source.width, source.height);
          const target = document.createElement('canvas');
          target.width = target.height = size;
          const ctx = target.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, size, size);
          target.toBlob((blob) => {
            if (blob && !signal.aborted) callbacks.current.onSnapshot?.(blob);
          }, 'image/png');
        } catch {
          // Saving a thumbnail is best-effort.
        }
      },
    });
    viewportRef.current = viewport;
    let environment: THREE.WebGLRenderTarget | undefined;
    if (!preview) {
      // Image-based lighting. A generated room gives the model a real light
      // environment -- soft gradients across curved surfaces, a hint of
      // reflection -- which is the single biggest difference between this and a
      // desktop slicer's viewport. Two directional lights on flat ambient could
      // never produce that; every surface facing the same way got the same
      // colour, so the model read as a flat silhouette.
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      environment = pmrem.fromScene(room, 0.04);
      scene.environment = environment.texture;
      room.dispose();
      pmrem.dispose();

      // One key light on top, purely for the contact shadow and a highlight
      // direction; the environment supplies the fill.
      // Mostly overhead. An oblique key threw a long shadow across the whole
      // bed; a print sitting on a plate wants a contact shadow beneath it.
      const keyLight = new THREE.DirectionalLight(0xffffff, 0.75);
      keyLight.position.set(60, 260, 90);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(2048, 2048);
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
      // Three's default shadow camera is a +/-5 unit box; on a 256mm bed the
      // model falls entirely outside it and no shadow is drawn at all.
      const shadowExtent = Math.max(volume.x, volume.y) * 0.75;
      keyLight.shadow.camera.left = -shadowExtent;
      keyLight.shadow.camera.right = shadowExtent;
      keyLight.shadow.camera.top = shadowExtent;
      keyLight.shadow.camera.bottom = -shadowExtent;
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = shadowExtent * 6;
      keyLight.shadow.camera.updateProjectionMatrix();
      scene.add(keyLight);
      keyLightRef.current = keyLight;

      builtVolumeRef.current = volume;
      // Grid - use the larger dimension for the grid size
      const gridSize = Math.max(volume.x, volume.y);
      const gridDivisions = Math.ceil(gridSize / 16);
      const gridHelper = new THREE.GridHelper(gridSize, gridDivisions, 0x444444, 0x333333);
      scene.add(gridHelper);
      gridRef.current = gridHelper;

      // Build plate indicator
      const plateGeometry = new THREE.PlaneGeometry(volume.x, volume.y);
      const plateMaterial = new THREE.MeshBasicMaterial({
        color: 0x00ae42,
        transparent: true,
        opacity: 0.15,
        side: THREE.DoubleSide,
      });
      const plate = new THREE.Mesh(plateGeometry, plateMaterial);
      plate.rotation.x = -Math.PI / 2;
      plate.position.y = -0.5; // Slightly below Y=0 so models sit on top
      scene.add(plate);
      plateRef.current = plate;

      // Dedicated shadow catcher just above the plate. The plate itself is an
      // unlit MeshBasicMaterial and cannot receive shadows; ShadowMaterial draws
      // nothing but the shadow, so the tinted plate shows through unchanged.
      // Without a contact shadow the model reads as pasted onto the background
      // rather than resting on the bed.
      const shadowCatcher = new THREE.Mesh(
        new THREE.PlaneGeometry(volume.x, volume.y),
        new THREE.ShadowMaterial({ opacity: 0.22 }),
      );
      shadowCatcher.rotation.x = -Math.PI / 2;
      shadowCatcher.position.y = -0.49;
      shadowCatcher.receiveShadow = true;
      scene.add(shadowCatcher);
      shadowCatcherRef.current = shadowCatcher;
    }

    async function load() {
      if (fileType !== 'stl' && fileType !== '3mf' && !isStepFile && !preview) {
        throw new Error(t('modelViewer.errors.unsupportedFormat'));
      }
      const token = getAuthToken();
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const response = await fetch(url, { headers, signal });
      if (!response.ok || response.status === 204) throw new Error(failed);
      const buffer = await response.arrayBuffer();
      if (signal.aborted) return;
      if (preview) {
        const group = await parseModelPreview(buffer);
        if (signal.aborted) {
          disposeModel(group);
          return;
        }
        scene.add(group);
        viewport.frame(new THREE.Box3().setFromObject(group, true));
      } else if (fileType === 'stl') {
        const geometry = new STLLoader().parse(buffer);
        geometry.computeVertexNormals();
        geometry.rotateX(-Math.PI / 2);
        setStlGeometry(geometry);
      } else if (fileType === '3mf') {
        const parsed = await parse3MF(buffer);
        if (signal.aborted) return;
        if (!parsed.objects.size) throw new Error(t('modelViewer.errors.noMeshes'));
        setParsedData(parsed);
      } else {
        const meshes = await parseStepInWorker(buffer);
        if (!signal.aborted) setStepMeshes(meshes);
      }
    }
    load().catch((err: Error) => {
      if (err.message === 'no-meshes') fail(t('modelViewer.errors.noMeshes'));
      else fail(preview || err.message === 'error' ? failed : err.message);
    });

    return () => {
      controller.abort();
      viewport.dispose();
      disposeModel(scene);
      scene.environment = null;
      environment?.dispose();
      keyLightRef.current?.shadow.dispose();
      renderer.dispose();
      viewportRef.current = null;
      sceneRef.current = null;
      modelGroupRef.current = null;
      plateRef.current = null;
      gridRef.current = null;
      keyLightRef.current = null;
      shadowCatcherRef.current = null;
    };
    // The bed is read on mount and kept up to date by the effect below:
    // a bed that arrives later (#3813) must not reload the model.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, fileType, preview, isStepFile, t]);

  // --- The bed follows the build volume without reloading the model (#3813) --
  // Declared before the placement effect, which moves the new grid to the
  // plate centre in the same commit.
  useEffect(() => {
    const scene = sceneRef.current;
    if (preview || !scene || builtVolumeRef.current === volume) return;
    builtVolumeRef.current = volume;
    const size = Math.max(volume.x, volume.y);
    const old = gridRef.current;
    const grid = new THREE.GridHelper(size, Math.ceil(size / 16), 0x444444, 0x333333);
    if (old) {
      grid.position.copy(old.position);
      scene.remove(old);
      old.geometry.dispose();
      (old.material as THREE.Material).dispose();
    }
    scene.add(grid);
    gridRef.current = grid;
    for (const mesh of [plateRef.current, shadowCatcherRef.current]) {
      if (!mesh) continue;
      mesh.geometry.dispose();
      mesh.geometry = new THREE.PlaneGeometry(volume.x, volume.y);
    }
    const light = keyLightRef.current;
    if (light) {
      const extent = size * 0.75;
      light.shadow.camera.left = -extent;
      light.shadow.camera.right = extent;
      light.shadow.camera.top = extent;
      light.shadow.camera.bottom = -extent;
      light.shadow.camera.far = extent * 6;
      light.shadow.camera.updateProjectionMatrix();
    }
  }, [volume, preview]);

  useEffect(() => {
    if (!sceneRef.current || !viewportRef.current) return;
    if (!parsedData && !stlGeometry && !stepMeshes) return;

    if (modelGroupRef.current) {
      sceneRef.current.remove(modelGroupRef.current);
      disposeModel(modelGroupRef.current);
    }

    // STL and STEP are plain single models with no plate/build-item layout;
    // they share the same centre-on-plate placement below.
    const isPlainModel = !!stlGeometry || !!stepMeshes;
    const group = stlGeometry
      ? (() => {
          const materialColor = filamentColors?.[0] || '#00ae42';
          const material = new THREE.MeshStandardMaterial({
            color: new THREE.Color(materialColor),
            roughness: 0.62,
            metalness: 0.0,
            envMapIntensity: 0.55,
          });
          const mesh = new THREE.Mesh(stlGeometry, material);
          mesh.castShadow = true;
          const stlGroup = new THREE.Group();
          stlGroup.add(mesh);
          return stlGroup;
        })()
      : stepMeshes
        ? buildStepGroup(stepMeshes, filamentColors)
        : buildModelGroup(parsedData!, selectedPlateId ?? null, filamentColors);
    modelGroupRef.current = group;
    sceneRef.current.add(group);

    // Get bounding box to position model
    const box = new THREE.Box3().setFromObject(group);
    const center = box.getCenter(new THREE.Vector3());

    // Always place models on the build plate (Y=0)
    group.position.y = -box.min.y;

    const selectedPlateBounds = (!isPlainModel && selectedPlateId != null && parsedData!.buildItems.length > 0)
      ? parsedData!.plateBounds.get(selectedPlateId)
      : undefined;
    const selectedPlateOffset = (!isPlainModel && selectedPlateId != null)
      ? parsedData!.plateOffsets.get(selectedPlateId)
      : undefined;
    const plateCenterX = volume.x / 2;
    const plateCenterZ = volume.y / 2;

    if (selectedPlateBounds) {
      // Printer minimum Y is the front edge: maximum Z in the viewer.
      group.position.x = selectedPlateBounds.minX - box.min.x;
      group.position.z = volume.y - selectedPlateBounds.minY - box.max.z;
    } else if (selectedPlateOffset && parsedData!.buildItems.length > 0) {
      group.position.x = plateCenterX - selectedPlateOffset.offsetX;
      group.position.z = plateCenterZ + selectedPlateOffset.offsetY;
    } else if (isPlainModel || parsedData!.buildItems.length === 0 || selectedPlateId != null) {
      group.position.x = plateCenterX - center.x;
      group.position.z = plateCenterZ - center.z;
    } else {
      // The printer origin is the front-left corner of the displayed bed.
      group.position.z = volume.y;
    }

    if (plateRef.current) {
      plateRef.current.position.x = plateCenterX;
      plateRef.current.position.z = plateCenterZ;
    }

    if (gridRef.current) {
      gridRef.current.position.x = plateCenterX;
      gridRef.current.position.z = plateCenterZ;
    }

    // Follows the plate, or the shadow lands on empty space beside the bed.
    if (shadowCatcherRef.current) {
      shadowCatcherRef.current.position.x = plateCenterX;
      shadowCatcherRef.current.position.z = plateCenterZ;
    }

    // Recalculate bounding box after positioning
    const finalBox = new THREE.Box3().setFromObject(group);

    viewportRef.current.frame(finalBox, Math.hypot(volume.x, volume.y));
  }, [parsedData, stlGeometry, stepMeshes, selectedPlateId, filamentColors, volume]);

  return (
    <div className={`relative model-viewer ${className}`} data-preview={preview || undefined}>
      <div ref={containerRef} className="model-viewport" />

      {loading && !(preview && onReady) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-bambu-dark/80 px-6 text-center">
          <Loader2 className="w-8 h-8 text-bambu-green animate-spin" />
          {isStepFile && (
            <div role="status" className="space-y-1">
              <p className="text-sm text-white tabular-nums">
                {t('modelViewer.stepConverting', { seconds: stepLoadSeconds })}
              </p>
              <p className="text-xs text-bambu-gray">{t('modelViewer.stepSlowHint')}</p>
            </div>
          )}
        </div>
      )}

      {error && !onUnavailable && (
        <div className="absolute inset-0 flex items-center justify-center bg-bambu-dark/80">
          <p className="text-red-400">{error}</p>
        </div>
      )}

      <div className="model-viewer-tools" style={{ visibility: loading || error ? 'hidden' : 'visible' }}
        onDoubleClick={event => event.stopPropagation()}>
        <div>
          {(['angle', 'top', 'bottom'] as const).map(option => (
            <button type="button" key={option} aria-pressed={view === option}
              onClick={() => viewportRef.current?.setView(option)}>
              {t(`modelViewer.${option}`)}
            </button>
          ))}
        </div>
        <div>
          <button type="button" aria-label={t('fileManager.preview.zoomOut')} title={t('fileManager.preview.zoomOut')}
            onClick={() => viewportRef.current?.zoom(1.25)}><ZoomOut size={18} /></button>
          <button type="button" aria-label={t('modelViewer.resetView')} title={t('modelViewer.resetView')}
            onClick={() => viewportRef.current?.setView('angle')}><RotateCcw size={17} /></button>
          <button type="button" aria-label={t('fileManager.preview.zoomIn')} title={t('fileManager.preview.zoomIn')}
            onClick={() => viewportRef.current?.zoom(0.8)}><ZoomIn size={18} /></button>
        </div>
      </div>
    </div>
  );
}
