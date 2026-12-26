/** Exercise the actual GLB decoder, framing and OrbitControls without a GPU. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ModelViewer } from '../../components/ModelViewer';

const mocks = vi.hoisted(() => ({
  draw: vi.fn(),
  dispose: vi.fn(),
  failRenderer: false,
}));
vi.mock('three', async importOriginal => {
  const actual = await importOriginal<typeof import('three')>();
  class Renderer {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false };
    constructor() {
      if (mocks.failRenderer) throw new Error('WebGL unavailable');
    }
    setPixelRatio() {}
    setSize() {}
    render = mocks.draw;
    dispose = mocks.dispose;
  }
  return { ...actual, WebGLRenderer: Renderer };
});
vi.mock('../../api/client', () => ({ getAuthToken: () => 'my-token' }));

// A real self-contained GLB of one scalene facet, centered away from the origin.
function glb() {
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [10, 20, 0], max: [15, 32, 4] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.8, 0.25, 0.18, 1] } }],
  });
  const length = Math.ceil(json.length / 4) * 4;
  const buffer = new ArrayBuffer(28 + length + 36);
  new Uint32Array(buffer, 0, 5).set([0x46546c67, 2, buffer.byteLength, length, 0x4e4f534a]);
  new Uint8Array(buffer, 20, length).set(new TextEncoder().encode(json.padEnd(length)));
  new Uint32Array(buffer, 20 + length, 2).set([36, 0x004e4942]);
  new Float32Array(buffer, 28 + length).set([10, 20, 0, 15, 20, 0, 10, 32, 4]);
  return buffer;
}

const props = { url: '/preview?plate_id=1', fileType: 'glb' };
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
function flush() {
  const queued = [...frames.values()];
  frames.clear();
  act(() => { queued.forEach(cb => cb(performance.now())); });
}

describe('lightweight preview', () => {
  beforeEach(() => {
    mocks.draw.mockClear();
    mocks.dispose.mockClear();
    mocks.failRenderer = false;
    frames.clear();
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(540);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(++frameId, cb);
      return frameId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(glb())));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders one correctly oriented and coloured frame, then sleeps until input', async () => {
    const onReady = vi.fn();
    const { unmount, rerender } = render(<ModelViewer {...props} onReady={onReady} />);
    await waitFor(() => expect(frames.size).toBe(1));
    expect(fetch).toHaveBeenCalledWith(props.url, expect.objectContaining({ headers: { Authorization: 'Bearer my-token' } }));
    expect(onReady).not.toHaveBeenCalled();
    flush();
    expect(onReady).toHaveBeenCalledOnce();
    expect(mocks.draw).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    const [scene, camera] = mocks.draw.mock.calls[0] as [THREE.Scene, THREE.PerspectiveCamera];
    expect(scene.children.some(node => node instanceof THREE.GridHelper || node.castShadow)).toBe(false);
    const mesh = scene.getObjectByProperty('isMesh', true) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const bounds = new THREE.Box3().setFromObject(mesh, true);
    expect(bounds.getCenter(new THREE.Vector3()).length()).toBeLessThan(1e-6);
    const dimensions = bounds.getSize(new THREE.Vector3());
    expect(dimensions.y).toBeCloseTo(4);
    expect(dimensions.z).toBeCloseTo(12);
    expect(mesh.material.color.r).toBeCloseTo(0.8);
    expect(mesh.material.flatShading).toBe(true);
    const initial = camera.position.clone();
    const disposeGeometry = vi.spyOn(mesh.geometry, 'dispose');
    rerender(<ModelViewer {...props} onReady={() => {}} />);
    expect(fetch).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);

    const canvas = document.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'ArrowLeft' });
    fireEvent.keyDown(canvas, { key: 'ArrowUp' });
    expect(frames.size).toBe(1);
    flush();
    expect(camera.position.equals(initial)).toBe(false);
    expect(frames.size).toBe(0);
    fireEvent.keyDown(canvas, { key: 'Home' });
    flush();
    expect(camera.position.distanceTo(initial)).toBeLessThan(1e-6);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(camera.position.length()).toBeCloseTo(initial.length() * 0.8);
    expect(frames.size).toBe(1);

    unmount();
    expect(frames.size).toBe(0);
    expect(mocks.dispose).toHaveBeenCalledOnce();
    expect(disposeGeometry).toHaveBeenCalledOnce();
  });

  it('selects opposite poles and returns to the original angle', async () => {
    render(<ModelViewer {...props} />);
    await waitFor(() => expect(frames.size).toBe(1));
    flush();
    const camera: THREE.Camera = mocks.draw.mock.calls[0][1];
    const initial = camera.position.clone();
    const choices = document.querySelectorAll('button[aria-pressed]');
    fireEvent.click(choices[1]);
    flush();
    expect(camera.position.y).toBeCloseTo(initial.length());
    expect(choices[1]).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(choices[2]);
    flush();
    expect(camera.position.y).toBeCloseTo(-initial.length());
    expect(choices[2]).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(choices[0]);
    flush();
    expect(camera.position.distanceTo(initial)).toBeLessThan(1e-6);
    expect(frames.size).toBe(0);
  });

  it.each([204, 403, 500, 200])('falls back without drawing an absent or invalid GLB (HTTP %s)', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(status === 204 ? null : 'invalid', { status })));
    const onUnavailable = vi.fn();
    const onReady = vi.fn();
    render(<ModelViewer {...props} onReady={onReady} onUnavailable={onUnavailable} />);
    await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
    expect(onReady).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(mocks.draw).not.toHaveBeenCalled();
  });

  it('avoids requesting expensive geometry when the device cannot create WebGL', () => {
    mocks.failRenderer = true;
    const onUnavailable = vi.fn();
    render(<ModelViewer {...props} onUnavailable={onUnavailable} />);
    expect(fetch).not.toHaveBeenCalled();
    expect(onUnavailable).toHaveBeenCalledOnce();
  });

  it('returns to the poster when a live WebGL context is lost', async () => {
    const onUnavailable = vi.fn();
    render(<ModelViewer {...props} onUnavailable={onUnavailable} />);
    await waitFor(() => expect(frames.size).toBe(1));
    flush();
    fireEvent(document.querySelector('canvas')!, new Event('webglcontextlost'));
    expect(onUnavailable).toHaveBeenCalledOnce();
    fireEvent(window, new Event('resize'));
    expect(frames.size).toBe(0);
  });

  it('cancels the previous plate and ignores late arrivals', async () => {
    const staleReady = vi.fn(), staleUnavailable = vi.fn();
    const response = Promise.withResolvers<Response>();
    const fetchMock = vi.fn().mockReturnValueOnce(response.promise).mockResolvedValueOnce(new Response(glb()));
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<ModelViewer {...props} onReady={staleReady} onUnavailable={staleUnavailable} />);
    const first = fetchMock.mock.calls[0][1].signal;
    const nextReady = vi.fn();
    rerender(<ModelViewer {...props} url="/preview?plate_id=2" onReady={nextReady} />);
    expect(first.aborted).toBe(true);
    await act(async () => response.resolve(new Response(glb())));
    await waitFor(() => expect(frames.size).toBe(1));
    flush();
    expect(nextReady).toHaveBeenCalledOnce();
    expect(staleReady).not.toHaveBeenCalled();
    expect(staleUnavailable).not.toHaveBeenCalled();
    expect(mocks.draw).toHaveBeenCalledOnce();
  });
});
