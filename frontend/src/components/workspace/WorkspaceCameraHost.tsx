import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { Host, type Feed } from './useCameraHost';

const WARM_MS = 12_000;

// Only the active Home camera can outlive its route. Keep its actual decoder
// inside this tab's app shell, never a recording or a second printer stream.
export function WorkspaceCameraHost({ children, printerId, home }: {
  children: ReactNode; printerId?: number; home: boolean;
}) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const allowed = printerId != null && feed?.id === printerId;
  const leavingHome = useEffectEvent(() => !home);

  useEffect(() => {
    if (!feed) return;
    const release = () => setFeed(current => current === feed ? null : current);
    if (!allowed) { release(); return; }
    if (!feed.detached) return;
    // A collapse, offline printer or explicit layout change on Home is a
    // real close. Returning through a loading route doesn't renew the timer.
    const network = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (!leavingHome() || document.hidden || network?.saveData) { release(); return; }
    const hide = () => { if (document.hidden) release(); };
    const timer = window.setTimeout(release, WARM_MS);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', release);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', release);
    };
  }, [feed, allowed]);

  return <Host.Provider value={printerId == null ? null : setFeed}>
    {children}
    {allowed && feed.render(feed.detached)}
  </Host.Provider>;
}
