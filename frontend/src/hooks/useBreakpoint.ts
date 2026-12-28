import { useEffect, useState } from 'react';

export function useBreakpoint(direction: 'below' | 'atLeast', width: number): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && (direction === 'below' ? window.innerWidth < width : window.innerWidth >= width)
  );

  useEffect(() => {
    const query = direction === 'below' ? `(max-width: ${width - 1}px)` : `(min-width: ${width}px)`;
    const media = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);

    setMatches(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [direction, width]);

  return matches;
}
