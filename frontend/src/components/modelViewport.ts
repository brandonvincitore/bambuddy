import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const sourceDirections = {
  angle: new THREE.Vector3(0.7, 0.5, 0.7).normalize(),
  top: new THREE.Vector3(0, 1, 0),
  bottom: new THREE.Vector3(0, -1, 0),
};

export type ModelView = keyof typeof sourceDirections;

interface ViewportOptions {
  container: HTMLElement;
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  label: string;
  preview: boolean;
  onFirstFrame: () => void;
  onError: () => void;
  onViewChange: (view: ModelView | null) => void;
}

/** An orbit viewer draws only when the subject, camera or viewport changes. */
export function createModelViewport({
  container, scene, renderer, label, preview, onFirstFrame, onError, onViewChange,
}: ViewportOptions) {
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', label);
  container.appendChild(canvas);
  const directions = preview
    ? { ...sourceDirections, angle: new THREE.Vector3(0.84, 1.03, 0.58).normalize() }
    : sourceDirections;
  const camera = new THREE.PerspectiveCamera(preview ? 32 : 45, 1, 0.1, 10000);
  camera.position.set(150, 150, 150);
  if (preview) {
    // Keep a soft key and rim in camera space. The underside gets the same
    // definition as the top without generating an environment or shadow map.
    const key = new THREE.DirectionalLight(0xfffcf8, 3.7);
    key.position.set(-3, 4, 4);
    const rim = new THREE.DirectionalLight(0xe1eeff, 2.8);
    rim.position.set(4, 1, -2);
    const bounce = new THREE.DirectionalLight(0xe0ebff, 1.9);
    bounce.position.set(-1, -3, -1);
    key.target = rim.target = bounce.target = camera;
    camera.add(key, rim, bounce);
    scene.add(camera, new THREE.AmbientLight(0xf4f8ff, 1.1));
  }
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  controls.dampingFactor = 0.32;

  let bounds: THREE.Box3 | null = null;
  let bed = 0;
  let distance = 0;
  let view: ModelView | null = null;
  let pending: number | null = null;
  let ready = false;
  let active = true;

  function changeView(next: ModelView | null) {
    if (view === next) return;
    view = next;
    onViewChange(next);
  }

  function fail() {
    if (!active) return;
    active = false;
    onError();
  }

  function draw() {
    pending = null;
    if (!active || !bounds || !container.clientWidth || !container.clientHeight) return;
    try {
      // Damping dispatches another change until movement settles. Multiple
      // pointer events in the same frame share a single scheduled render.
      controls.update();
      if (view && camera.position.clone().sub(controls.target).normalize().dot(directions[view]) < 0.99999) {
        changeView(null);
      }
      renderer.render(scene, camera);
    } catch {
      fail();
      return;
    }
    if (!ready) {
      ready = true;
      onFirstFrame();
    }
  }

  function requestDraw() {
    if (active && bounds && pending === null) pending = requestAnimationFrame(draw);
  }

  function frameDistance() {
    if (!bounds) return;
    // Fit a sphere against *both* fields of view. A tall phone's horizontal
    // field of view can be far smaller than the vertical one.
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 0.001);
    const vertical = THREE.MathUtils.degToRad(camera.fov);
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * camera.aspect);
    distance = (preview ? 1.04 : 1.15) * radius / Math.sin(Math.min(vertical, horizontal) / 2);
    controls.minDistance = Math.max(radius * 0.05, 0.05);
    controls.maxDistance = distance * 8;
    camera.near = Math.max(distance / 1000, 0.01);
    camera.far = controls.maxDistance + radius * 4 + bed;
  }

  function setView(next: ModelView) {
    if (!bounds) return;
    // Consume any residual inertia before placing the camera exactly on a
    // preset, even if the user tapped it in the middle of a drag.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    bounds.getCenter(controls.target);
    camera.position.copy(controls.target).addScaledVector(directions[next], distance);
    controls.update();
    changeView(next);
    requestDraw();
  }

  function frame(box: THREE.Box3, plateDiagonal = 0) {
    bounds = box;
    bed = plateDiagonal;
    frameDistance();
    camera.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = renderer.shadowMap.enabled;
    setView('angle');
  }

  function zoom(factor: number) {
    const offset = camera.position.clone().sub(controls.target);
    const length = THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance);
    camera.position.copy(controls.target).addScaledVector(offset.normalize(), length);
    controls.update();
    requestDraw();
  }

  function keydown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || !bounds) return;
    const step = Math.PI / 16;
    const offset = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    switch (event.key) {
      case 'ArrowLeft': offset.theta += step; break;
      case 'ArrowRight': offset.theta -= step; break;
      case 'ArrowUp': offset.phi -= step; break;
      case 'ArrowDown': offset.phi += step; break;
      case '+': case '=': zoom(0.8); break;
      case '-': zoom(1.25); break;
      case 'Home': setView('angle'); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key.startsWith('Arrow')) {
      camera.position.setFromSpherical(offset.makeSafe()).add(controls.target);
      controls.update();
      requestDraw();
    }
  }

  function resize() {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;
    const previous = distance;
    camera.aspect = width / height;
    frameDistance();
    if (previous && previous !== distance) zoom(distance / previous);
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    requestDraw();
  }

  controls.addEventListener('change', requestDraw);
  canvas.addEventListener('keydown', keydown);
  canvas.addEventListener('webglcontextlost', fail);
  window.addEventListener('resize', resize);
  document.addEventListener('fullscreenchange', resize);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  return {
    frame, setView, zoom,
    dispose() {
      active = false;
      if (pending !== null) cancelAnimationFrame(pending);
      window.removeEventListener('resize', resize);
      document.removeEventListener('fullscreenchange', resize);
      observer.disconnect();
      canvas.removeEventListener('keydown', keydown);
      canvas.removeEventListener('webglcontextlost', fail);
      controls.removeEventListener('change', requestDraw);
      controls.dispose();
      canvas.remove();
    },
  };
}
