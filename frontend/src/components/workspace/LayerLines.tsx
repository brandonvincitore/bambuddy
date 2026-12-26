import { memo, useEffect, useRef } from 'react';

// A stack of offset, closed tool paths. Resolution independent and decorative,
// never used to encode print completion or a physical layer count.
export const LayerLines = memo(function LayerLines({ printing, finished }: { printing: boolean; finished: boolean }) {
  const drawing = useRef<SVGSVGElement>(null);
  const watching = useRef(false);

  // A single wave through the layers on a witnessed finish. No replay on
  // reload, reconnect or printer switch, and no animation while monitoring.
  useEffect(() => {
    const justFinished = watching.current && finished;
    watching.current = printing;
    if (!justFinished || document.hidden || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    const wave = Array.from(drawing.current?.children ?? []).map((path, index) => path.animate?.(
      [{ opacity: 1 }, { opacity: 0.12, strokeWidth: 3 }, { opacity: 1 }],
      { delay: index * 34, duration: 640, easing: 'ease-in-out' },
    ));
    return () => wave.forEach(animation => animation?.cancel());
  }, [printing, finished]);

  return <svg ref={drawing} aria-hidden="true" viewBox="0 0 430 340" className="ws-layer-lines" fill="none" stroke="currentColor">
    {Array.from({ length: 26 }, (_, i) => <path key={i}
      d="M110 9C221-64 350 46 332 92S204 142 162 192C117 246 32 237 13 180S14 73 110 9Z"
      transform={`translate(${75 + 2 * i} ${i * 6 - 31}) rotate(${-22 + i * 2.4} 174 103)`} />)}
  </svg>;
});
