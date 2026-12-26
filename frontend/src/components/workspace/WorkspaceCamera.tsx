import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Lightbulb, Maximize2, X } from 'lucide-react';
import type { Printer } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import type { CameraQuality, CameraStreamStats } from '../../utils/cameraQuality';
import { CameraTile } from '../CameraTile';
import { isSideways } from '../../hooks/useSidewaysBox';
import { useCameraHost } from './useCameraHost';
import { CameraZoom } from './CameraZoom';
import { WorkspaceCameraQuality } from './WorkspaceCameraQuality';
import './workspaceCamera.css';

export interface WorkspaceCameraProps {
  printer: Printer;
  controller?: Ref<{ id: number; expand: () => void }>;
  onDismiss?: () => void;
  slot?: HTMLElement | null;
  monitor?: HTMLElement | null;
  enabled?: boolean;
  light?: boolean;
  lightPending?: boolean;
  toggleLight?: () => void;
}

function readQuality(key: string): CameraQuality {
  try {
    const value = localStorage.getItem(key);
    if (value === 'high' || value === 'balanced' || value === 'saver') return value;
  } catch { /* Storage may be unavailable in private browsing. */ }
  return 'auto';
}

export function WorkspaceCamera(props: WorkspaceCameraProps) {
  const { user } = useAuth();
  const storageKey = `workspace:${user?.id ?? 'local'}:camera:${props.printer.id}:quality`;
  const render = (parked: boolean) => <Camera key={storageKey} storageKey={storageKey} {...props} parked={parked} />;
  const hosted = useCameraHost(props.printer.id, !!(props.controller && (props.slot || props.monitor)), render);
  return hosted ? null : render(false);
}

function Camera({ storageKey, parked, controller, onDismiss, printer, slot, monitor, enabled, light, lightPending, toggleLight }:
  WorkspaceCameraProps & { storageKey: string; parked: boolean }) {
  const { t } = useTranslation();
  const [quality, setQuality] = useState(() => readQuality(storageKey));
  const [stats, setStats] = useState<CameraStreamStats | null>(null);
  const retryVideo = useRef<(() => void) | null>(null);
  const selectQuality = (value: CameraQuality) => {
    setQuality(value);
    try { localStorage.setItem(storageKey, value); } catch { /* Session only. */ }
  };
  const [open, setExpanded] = useState(!!onDismiss);
  const expanded = open && !parked;
  if (open && parked) setExpanded(false);
  const parking = useRef<HTMLDivElement>(null);
  useImperativeHandle(parked ? null : controller, () => ({ id: printer.id, expand: () => setExpanded(true) }), [printer.id]);
  const exit = useCallback(() => {
    setExpanded(false);
    onDismiss?.();
  }, [onDismiss]);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  // Keep the portal target and decoder alive when rotating the phone rebuilds
  // the grid, switching into At a glance, or entering/leaving fullscreen.
  const [stage] = useState(() => {
    const element = document.createElement('div');
    element.className = 'ws-camera-stage';
    return element;
  });
  const inline = monitor ?? slot;
  useLayoutEffect(() => {
    const target = parked ? parking.current : expanded ? dialog.current : inline;
    if (!target) return;
    if (parked) trigger.current = null;
    stage.inert = !!monitor || parked;
    if (monitor) stage.setAttribute('aria-hidden', 'true');
    else stage.removeAttribute('aria-hidden');
    if (stage.parentNode !== target) target.appendChild(stage);
    if (!expanded && trigger.current) {
      trigger.current.focus({ preventScroll: true });
      trigger.current = null;
    }
  }, [stage, expanded, inline, monitor, parked]);
  useLayoutEffect(() => () => stage.remove(), [stage]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const viewer = dialog.current!;
    viewer.showModal();
    // iPhone Safari and some embedded browsers only support native fullscreen
    // for <video>. The modal already fills the visual viewport on those devices.
    let native = false;
    const onFullscreen = () => {
      if (document.fullscreenElement === stage) native = true;
      else if (native) exit();
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    stage.requestFullscreen?.().catch(() => {});
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreen);
      if (document.fullscreenElement === stage) void document.exitFullscreen().catch(() => {});
      viewer.close();
    };
  }, [expanded, stage, exit]);

  const toggle = () => {
    if (expanded) return exit();
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setExpanded(true);
  };
  const action = t(expanded ? 'camera.exitFullscreen' : 'camera.fullscreen');
  // Only retain healthy, compressed video. Never start a player, poll a
  // failed camera, or spend Data saver bandwidth away from the workspace.
  const keepPlaying = stats && stats.transport !== 'mjpeg' && stats.profile !== 'saver' && quality !== 'saver';
  if (parked && !keepPlaying) return null;
  return <>
    {parked && <div ref={parking} className="ws-camera-parked" inert aria-hidden="true" />}
    {expanded && <dialog className="ws-camera-full" aria-label={printer.name} ref={dialog}
      onCancel={exit} />}
    {(inline || expanded) && createPortal(<>
      <CameraTile mode="live" printerId={printer.id} printerName={printer.name}
        cameraRotation={printer.camera_rotation} connected snapshotIntervalMs={10000} minimal
        quality={quality} onStreamStats={setStats} retryVideoRef={retryVideo}
        onClick={toggle} actionLabel={action + ' · ' + printer.name} />
      {expanded && <CameraZoom stage={stage} sideways={isSideways(printer.camera_rotation ?? 0)} />}
      {!monitor && !parked && <div className="ws-camera-tools">
        <WorkspaceCameraQuality quality={quality} select={selectQuality} stats={stats}
          retry={() => retryVideo.current?.()} />
        {toggleLight && <button aria-label={t(light ? 'printers.chamberLightOff' : 'printers.chamberLightOn')}
          disabled={!enabled || lightPending} aria-pressed={light} onClick={toggleLight}><Lightbulb /></button>}
        <button aria-label={action} title={action} onClick={toggle}>{expanded ? <X /> : <Maximize2 />}</button>
      </div>}
    </>, stage)}
  </>;
}
