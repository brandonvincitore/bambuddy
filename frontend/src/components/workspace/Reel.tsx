import { useEffect, useRef, useState } from 'react';
import { Disc3 } from 'lucide-react';

// The source photo uses red for the winding and neutral grays for the housing.
// Recolor only the red channel's excess, retaining the reel, texture and highlights.
export function Reel({ color }: { color: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const ctx = canvas.current?.getContext('2d');
      if (!ctx) return;
      const rgb = [0, 2, 4].map(offset => parseInt(color.slice(offset, offset + 2), 16));
      ctx.clearRect(0, 0, 280, 280);
      ctx.drawImage(image, 0, 0, 280, 280);
      const pixels = ctx.getImageData(0, 0, 280, 280);
      const data = pixels.data;
      for (let i = 0; i < data.length; i += 4) {
        const neutral = Math.max(data[i + 1], data[i + 2]);
        const tint = (data[i] - neutral) / 255;
        if (tint <= 0.04) continue;
        for (let c = 0; c < 3; c++) data[i + c] = neutral + tint * rgb[c];
      }
      ctx.putImageData(pixels, 0, 0);
    };
    image.onerror = () => setFailed(true);
    image.src = '/img/workspace-reel.png';
    return () => { image.onload = image.onerror = null; };
  }, [color]);
  return failed ? <Disc3 color={'#' + color} /> : <canvas aria-hidden ref={canvas} width={280} height={280} />;
}
