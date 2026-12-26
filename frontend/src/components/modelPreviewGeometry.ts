import * as THREE from 'three';

export function disposeModel(group: THREE.Object3D) {
  group.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.GridHelper) {
      child.geometry.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) material.dispose();
    }
  });
}

/**
 * The preview service emits self-contained meshes in printer coordinates.
 * Keep their per-filament base colours and shade them as matte plastic.
 */
export async function parseModelPreview(buffer: ArrayBuffer): Promise<THREE.Group> {
  if (buffer.byteLength < 12 || new DataView(buffer).getUint32(0, true) !== 0x46546c67) {
    throw new Error('Invalid GLB');
  }
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(() => { throw new Error('Unexpected external resource'); });
  const { scene } = await new GLTFLoader(manager).parseAsync(buffer, '');
  try {
    scene.rotateX(-Math.PI / 2);
    let hasFaces = false;
    scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const geometry = child.geometry;
      const positions = geometry.getAttribute('position');
      if (!positions || (geometry.getIndex()?.count ?? positions.count) < 3) return;
      hasFaces = true;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (!(material instanceof THREE.MeshStandardMaterial)) continue;
        // A slicer's pure black absorbs all diffuse light. Fade in a cool
        // graphite floor for very dark filament so recesses remain visible.
        const { r, g, b } = material.color;
        const lift = Math.max(0, 1 - Math.max(r, g, b) / 0.10);
        material.color.add(new THREE.Color(0.074, 0.083, 0.094).multiplyScalar(lift));
        material.metalness = 0;
        material.roughness = 0.58;
        // The service shares vertices across sharp edges. Derive the
        // face normal in the shader instead of smoothing holes and rims.
        material.flatShading = !geometry.hasAttribute('normal');
      }
    });
    const box = new THREE.Box3().setFromObject(scene, true);
    const size = box.getSize(new THREE.Vector3()).length();
    if (!hasFaces || !size || !Number.isFinite(size)) throw new Error('Empty preview');
    scene.position.sub(box.getCenter(new THREE.Vector3()));
    return scene;
  } catch (error) {
    disposeModel(scene);
    throw error;
  }
}
