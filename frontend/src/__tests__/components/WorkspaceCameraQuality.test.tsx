import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Printer } from '../../api/client';
import { CameraTile } from '../../components/CameraTile';
import { WorkspaceCameraHost } from '../../components/workspace/WorkspaceCameraHost';
import { WorkspaceCamera } from '../../components/workspace/WorkspaceCamera';

const user = { id: 7 };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user }) }));
vi.mock('../../components/CameraTile', () => ({
  CameraTile: vi.fn(({ quality }) => <div data-testid="feed">{quality}</div>),
}));

const trigger = () => screen.getByRole('button', { name: /^Video quality · / });
const picker = () => screen.getByRole('dialog', { name: 'Video quality' });
const feed = () => screen.getByTestId('feed');
let slot: HTMLDivElement;
function camera(id = 1) {
  return <WorkspaceCamera printer={{ id, name: 'H2D' } as Printer} slot={slot} />;
}

function streamControls() {
  const props = vi.mocked(CameraTile).mock.calls.at(-1)![0];
  const retry = vi.fn();
  props.retryVideoRef!.current = retry;
  return { retry, report: props.onStreamStats! };
}

describe('Workspace camera quality', () => {
  beforeEach(() => {
    slot = document.body.appendChild(document.createElement('div'));
    user.id = 7;
    const saved = new Map<string, string>();
    vi.mocked(localStorage.getItem).mockImplementation(key => saved.get(key) ?? null);
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => { saved.set(key, value); });
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  });
  afterEach(() => {
    cleanup();
    slot.remove();
    vi.mocked(localStorage.getItem).mockReset();
    vi.mocked(localStorage.setItem).mockReset();
  });

  const controller = { current: null };
  function home(active: boolean, id: number | undefined = 1, visible = active) {
    return <WorkspaceCameraHost home={active} printerId={id}>
      {visible && <WorkspaceCamera printer={{ id, name: 'H2D' } as Printer} controller={controller} slot={slot} />}
    </WorkspaceCameraHost>;
  }

  it('moves one live player between Home and its inert host, then releases it after a short absence', () => {
    vi.useFakeTimers();
    try {
      const view = render(home(true));
      const original = feed();
      act(() => streamControls().report({ transport: 'mp4', profile: 'high' }));
      fireEvent.click(trigger());
      view.rerender(home(false));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(controller.current).toBeNull();
      expect(original.closest('.ws-camera-parked')).toHaveAttribute('inert');
      act(() => vi.advanceTimersByTime(8000));
      view.rerender(home(true));
      expect(feed()).toBe(original);
      expect(slot).toContainElement(original);
      act(() => vi.advanceTimersByTime(8000));
      expect(feed()).toBe(original);
      view.rerender(home(false));
      act(() => vi.advanceTimersByTime(12000));
      expect(original.isConnected).toBe(false);
      view.rerender(home(true));
      expect(feed()).not.toBe(original);
    } finally { vi.useRealTimers(); }
  });

  it.each(['saver', 'mjpeg', 'connecting', 'collapse', 'printer', 'access', 'pagehide'])(
    'never keeps a hidden player after %s', reason => {
      const view = render(home(true));
      const original = feed();
      if (reason !== 'connecting') act(() => streamControls().report({
        transport: reason === 'mjpeg' ? 'mjpeg' : 'webrtc',
        profile: reason === 'saver' ? 'saver' : 'high',
      }));
      view.rerender(home(reason === 'collapse', 1, false));
      if (reason === 'printer') view.rerender(home(false, 2));
      if (reason === 'access') view.rerender(<WorkspaceCameraHost home={false}>{null}</WorkspaceCameraHost>);
      if (reason === 'pagehide') fireEvent(window, new Event('pagehide'));
      expect(original.isConnected).toBe(false);
      expect(document.querySelector('[data-testid=feed]')).toBeNull();
    },
  );

  it('starts on Auto and remembers manual choices for this user and printer only', () => {
    const view = render(camera());
    const original = feed();
    expect(original).toHaveTextContent('auto');
    fireEvent.click(trigger());
    expect(within(picker()).getByRole('button', { pressed: true })).toHaveFocus();
    fireEvent.click(within(picker()).getByRole('button', { name: 'Data saver' }));
    expect(trigger()).toHaveFocus();
    expect(feed()).toBe(original);
    expect(feed()).toHaveTextContent('saver');
    view.rerender(camera(2));
    expect(feed()).toHaveTextContent('auto');
    view.rerender(camera());
    expect(feed()).toHaveTextContent('saver');
    user.id = 8;
    view.rerender(camera());
    expect(feed()).toHaveTextContent('auto');
  });

  it('shows actual WebRTC metrics and the current Auto profile, then only available fallback measurements', () => {
    render(camera());
    const { report } = streamControls();
    fireEvent.click(trigger());
    act(() => report({ transport: 'webrtc', profile: 'balanced', height: 720, fps: 15, bitrate: 1250000 }));
    expect(picker()).toHaveTextContent('WebRTC · 720p · 15 fps · 1.3 Mbps');
    expect(within(picker()).getByRole('button', { pressed: true })).toHaveTextContent('Balanced');
    act(() => report({ transport: 'mjpeg', height: 1080 }));
    expect(picker()).toHaveTextContent('MJPEG · 1080p');
    expect(picker()).not.toHaveTextContent(/fps|WebRTC|Mbps/);
    act(() => report(null));
    expect(picker()).not.toHaveTextContent('MJPEG');
  });

  it('offers retry instead of ineffective MJPEG choices, then restores the saved profile on H.264', () => {
    vi.mocked(localStorage.getItem).mockReturnValue('balanced');
    render(camera());
    const original = feed();
    const { retry, report } = streamControls();
    act(() => report({ transport: 'mjpeg', height: 1080 }));
    expect(trigger()).toHaveAccessibleName('Video quality · MJPEG');
    fireEvent.click(trigger());
    const menu = picker();
    expect(menu).toHaveTextContent('Video quality is fixed in compatibility mode.');
    expect(menu.querySelector('[aria-pressed]')).toBeNull();
    const button = within(menu).getByRole('button', { name: 'Retry video' });
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleDescription('Video quality is fixed in compatibility mode.');
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledOnce();
    act(() => report({ transport: 'mjpeg', height: 1080, switching: true }));
    expect(trigger()).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledOnce();
    act(() => report({ transport: 'mp4', profile: 'balanced', height: 720, fps: 24 }));
    expect(picker()).toBe(menu);
    expect(menu).toHaveTextContent('H.264 · 720p · 24 fps');
    expect(menu).not.toHaveTextContent(/MJPEG|Retry/);
    expect(within(menu).getByRole('button', { name: 'Balanced', pressed: true })).toHaveFocus();
    expect(trigger()).toHaveAccessibleName('Video quality · Balanced');
    expect(feed()).toBe(original);
    expect(feed()).toHaveTextContent('balanced');
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it('shows the playing profile during a switch and retries the requested profile after failure', () => {
    render(camera());
    const original = feed();
    const { retry, report } = streamControls();
    const playing = { transport: 'webrtc', profile: 'balanced', height: 720 } as const;
    act(() => report(playing));
    fireEvent.click(trigger());
    fireEvent.click(within(picker()).getByRole('button', { name: 'High' }));
    act(() => report({ ...playing, switching: true }));
    expect(trigger()).toHaveAttribute('aria-busy', 'true');
    expect(trigger()).toHaveAccessibleName('Video quality · Balanced');
    act(() => report({ ...playing, switchFailed: true }));
    expect(trigger()).toHaveAttribute('aria-busy', 'false');
    fireEvent.click(trigger());
    expect(within(picker()).getByRole('button', { pressed: true })).toHaveTextContent('Balanced');
    expect(picker()).toHaveTextContent('Video quality is unchanged.');
    fireEvent.click(within(picker()).getByRole('button', { name: 'Retry · High' }));
    expect(retry).toHaveBeenCalledOnce();
    fireEvent.click(within(picker()).getByRole('button', { name: 'High' }));
    expect(retry).toHaveBeenCalledTimes(2);
    act(() => report({ transport: 'webrtc', profile: 'high', height: 1080 }));
    expect(trigger()).toHaveAccessibleName('Video quality · High');
    fireEvent.click(trigger());
    expect(picker()).not.toHaveTextContent(/Retry|unchanged/);
    expect(feed()).toBe(original);
    expect(feed()).toHaveTextContent('high');
  });

  it('dismisses on backdrop or Escape without closing fullscreen or replacing the feed', () => {
    render(camera());
    const original = feed();
    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    fireEvent.click(trigger());
    fireEvent(picker(), new Event('cancel', { cancelable: true }));
    expect(trigger()).toHaveFocus();
    fireEvent.click(trigger());
    fireEvent.click(picker());
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('dialog', { name: 'H2D' })).toContainElement(original);
    fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    expect(slot).toContainElement(original);
  });

  it('ignores unknown saved values and lets manual selection work when storage is unavailable', () => {
    vi.mocked(localStorage.getItem).mockReturnValue('unknown');
    vi.mocked(localStorage.setItem).mockImplementation(() => { throw new Error('Storage unavailable'); });
    render(camera());
    expect(feed()).toHaveTextContent('auto');
    fireEvent.click(trigger());
    fireEvent.click(within(picker()).getByRole('button', { name: 'High' }));
    expect(feed()).toHaveTextContent('high');
  });
});
