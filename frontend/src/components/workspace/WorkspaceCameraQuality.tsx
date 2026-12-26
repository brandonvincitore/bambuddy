import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, CircleAlert, Loader2, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CameraQuality, CameraStreamStats } from '../../utils/cameraQuality';
import './workspaceCameraQuality.css';

function readout(stats: CameraStreamStats) {
  // The fallback decoder may only know the frame size. Never label a
  // requested rate as the frame rate the viewer is actually receiving.
  return [
    { webrtc: 'WebRTC', mp4: 'H.264', mjpeg: 'MJPEG' }[stats.transport],
    stats.height && `${stats.height}p`,
    stats.fps != null && `${Math.round(stats.fps)} fps`,
    stats.bitrate && `${(stats.bitrate / 1e6).toFixed(1)} Mbps`,
  ].filter(Boolean).join(' · ');
}

export function WorkspaceCameraQuality({ quality, select, stats, retry }: {
  quality: CameraQuality;
  select: (quality: CameraQuality) => void;
  stats: CameraStreamStats | null;
  retry: () => void;
}) {
  const { t } = useTranslation();
  const title = t('camera.quality.title');
  const label = (value: CameraQuality) => t(`camera.quality.${value}`);
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const fallback = stats?.transport === 'mjpeg';
  const switching = !!stats?.switching;
  const failed = !fallback && !switching && !!stats?.switchFailed;
  // A requested profile can differ from the one still playing. Keep the
  // saved choice for retry without claiming the switch already succeeded.
  const active = quality === 'auto' ? 'auto' : stats?.profile ?? quality;
  const display = fallback ? 'MJPEG' : label(active);
  const notice = fallback ? t('camera.quality.compatibility') : failed ? t('camera.quality.switchFailed') : null;

  // The video clips its contents. A native dialog stays above that clip
  // and the fullscreen viewer, including on iOS without Popover support.
  useLayoutEffect(() => {
    const picker = dialog.current;
    const button = trigger.current;
    if (!open || !picker || !button) return;
    const position = () => {
      const anchor = button.getBoundingClientRect();
      const below = anchor.bottom + 6;
      const above = anchor.top - picker.offsetHeight - 6;
      const flip = below + picker.offsetHeight > window.innerHeight - 10 && above >= 10;
      picker.style.setProperty('--quality-top', (flip ? above : below) + 'px');
      picker.style.setProperty('--quality-height', picker.offsetHeight + 'px');
      picker.style.setProperty('--quality-left', (anchor.right - picker.offsetWidth) + 'px');
    };
    picker.showModal();
    position();
    const resize = new ResizeObserver(position);
    resize.observe(picker);
    window.addEventListener('resize', position);
    return () => {
      window.removeEventListener('resize', position);
      resize.disconnect();
      picker.close();
      if (button.isConnected) button.focus({ preventScroll: true });
    };
  }, [open]);

  // A successful retry replaces the fallback action with the profile list.
  useLayoutEffect(() => {
    if (!open) return;
    dialog.current?.querySelector<HTMLButtonElement>('[aria-pressed=true], .ws-quality-retry')
      ?.focus({ preventScroll: true });
  }, [open, fallback, failed]);

  return <>
    <button type="button" ref={trigger} className="ws-quality-trigger" title={title}
      aria-label={title + ' · ' + display} aria-haspopup="dialog" aria-controls={open ? id : undefined}
      aria-busy={switching} aria-description={notice ?? undefined}
      aria-expanded={open} onClick={() => setOpen(true)}>
      <span>{display}</span>
      {switching ? <Loader2 aria-hidden className="motion-safe:animate-spin" />
        : failed ? <CircleAlert aria-hidden className="ws-quality-alert" />
          : <><SlidersHorizontal aria-hidden className="ws-quality-compact" />
            <ChevronDown aria-hidden className="ws-quality-wide" /></>}
    </button>
    {open && <dialog id={id} ref={dialog} aria-label={title} className="ws-quality-picker"
      onCancel={event => { event.stopPropagation(); setOpen(false); }}
      onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div>
        <header>{title}
          <button type="button" aria-label={t('common.close')} onClick={() => setOpen(false)}><X /></button>
        </header>
        {!fallback && (['auto', 'high', 'balanced', 'saver'] as const).map(value =>
          <button key={value} type="button" aria-pressed={active === value} onClick={() => {
            if (failed && value === quality) retry();
            else select(value);
            setOpen(false);
          }}>
            {label(value)}
            {quality === 'auto' && value === 'auto' && stats?.profile && <small>{label(stats.profile)}</small>}
            {active === value && <Check aria-hidden />}
          </button>)}
        {notice && <>
          <p role="status" id={id + '-notice'}>{notice}</p>
          <button type="button" className="ws-quality-retry" aria-disabled={switching}
            aria-describedby={id + '-notice'}
            onClick={() => { if (!switching) retry(); }}>
            <RefreshCw aria-hidden className={switching ? 'motion-safe:animate-spin' : undefined} />
            {fallback ? t('camera.quality.retryVideo') : t('camera.retry') + ' · ' + label(quality)}
          </button>
        </>}
        {stats && <footer>{readout(stats)}</footer>}
      </div>
    </dialog>}
  </>;
}
