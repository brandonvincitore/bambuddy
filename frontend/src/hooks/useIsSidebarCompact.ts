import { useState, useEffect } from 'react';

const SIDEBAR_COMPACT_BREAKPOINT = 1144;

export function useIsSidebarCompact(breakpoint = SIDEBAR_COMPACT_BREAKPOINT): boolean {
  const [isCompact, setIsCompact] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < breakpoint : false
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);

    const handleChange = (e: MediaQueryListEvent) => {
      setIsCompact(e.matches);
    };

    setIsCompact(mediaQuery.matches);

    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [breakpoint]);

  return isCompact;
}
