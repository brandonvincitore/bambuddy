import { memo } from 'react';

// A twisted shell, drawn bottom to top like a single-wall print. Each course
// hides the back of the one below. No image request or ongoing animation.
function contour(level: number, inset = 0) {
  const steps = 112;
  const radius = 116 + 30 * Math.cos(Math.PI * 2 * (level - .23)) - 10 * Math.cos(level * Math.PI * 4);
  const points = Array.from({ length: steps }, (_, i) => {
    const angle = i * Math.PI * 2 / steps;
    const relief = 1 + .12 * Math.sin(6 * angle + level * 5);
    const size = (radius - inset) * relief;
    const x = 207 + size * Math.cos(angle);
    const y = 384 - level * 290 + size * Math.sin(angle) * .34;
    return x.toFixed(1) + ' ' + y.toFixed(1);
  });
  return 'M' + points.join('L') + 'Z';
}

export const LoginArt = memo(function LoginArt() {
  return <svg className="ws-entry-art" viewBox="0 0 414 480" aria-hidden="true">
    <defs>
      <linearGradient id="entry-rim" x2="1" y2=".15">
        <stop stopColor="currentColor" stopOpacity=".3" />
        <stop offset=".35" stopColor="currentColor" />
        <stop offset=".74" stopColor="currentColor" stopOpacity=".28" />
        <stop offset="1" stopColor="currentColor" stopOpacity=".8" />
      </linearGradient>
      <linearGradient id="entry-core" x2="0" y2="1">
        <stop stopColor="currentColor" stopOpacity=".23" />
        <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
      </linearGradient>
    </defs>
    <g fill="none" stroke="currentColor" strokeWidth=".9" opacity=".27">
      {[130, 147, 164, 181].map(r => <ellipse key={r} cx="207" cy="384" rx={r} ry={r * .34} />)}
    </g>
    <g fill="var(--entry-field)" stroke="url(#entry-rim)" strokeWidth="1.6">
      {Array.from({ length: 81 }, (_, i) => <path key={i} d={contour(i / 80)} />)}
      <path d={contour(1, 8)} fill="url(#entry-core)" />
    </g>
  </svg>;
});
