import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { Printer } from '../../api/client';

function readSelection(key: string) {
  try { return Number(localStorage.getItem(key)); } catch { return undefined; }
}

// Home, links from Queue and the activity badge share one account-scoped
// selection. Follow an explicit printer link before mounting camera or controls.
export function useWorkspacePrinter(preferenceKey: string, printers?: Printer[]) {
  const key = preferenceKey + ':printer';
  const location = useLocation();
  const [choice, setChoice] = useState<{ key: string; id: number; navigation: string }>();
  const saved = choice?.key === key ? choice.id : readSelection(key);
  const match = location.pathname === '/' && /^#printer-card-(\d+)$/.exec(location.hash);
  const linked = match && (choice?.key !== key || choice.navigation !== location.key)
    ? printers?.find(p => p.id === Number(match[1])) : undefined;
  const selectPrinter = useCallback((id: number) => {
    setChoice({ key, id, navigation: location.key });
    try { localStorage.setItem(key, String(id)); } catch { /* Session only. */ }
  }, [key, location.key]);
  useEffect(() => {
    if (linked) selectPrinter(linked.id);
  }, [linked, selectPrinter]);
  return { currentPrinter: linked ?? printers?.find(p => p.id === saved) ?? printers?.[0], selectPrinter };
}
