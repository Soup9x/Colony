/** A color for the widget's background, taken from the cover. */

const known = new Map<string, Promise<string | null>>();

/**
 * The cover's color as CSS, or null when there's none to take (a grey cover, or an image
 * server that doesn't let pages read pixels). The cover itself is shown as it is.
 */
export function tintOf(url: string): Promise<string | null> {
  let p = known.get(url);
  if (!p) {
    if (known.size > 50) known.clear();
    known.set(url, (p = read(url).catch(() => null)));
  }
  return p;
}

async function read(url: string): Promise<string | null> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  await img.decode();
  const size = 24;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, size, size);
  return dominant(g.getImageData(0, 0, size, size).data);
}

/**
 * The hue most of the colorful pixels share, at a middle lightness so that text stays readable
 * on it in dark and light themes. `rgba` is canvas data.
 */
export function dominant(rgba: ArrayLike<number>): string | null {
  const bins = Array.from({ length: 12 }, () => ({ weight: 0, x: 0, y: 0, s: 0 }));
  let pixels = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    pixels++;
    const r = rgba[i]! / 255;
    const g = rgba[i + 1]! / 255;
    const b = rgba[i + 2]! / 255;
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma < 0.12) continue;
    const sector =
      max === r
        ? ((g - b) / chroma + 6) % 6
        : max === g
          ? (b - r) / chroma + 2
          : (r - g) / chroma + 4;
    const hue = sector * 60;
    const bin = bins[Math.floor((hue + 15) / 30) % 12]!;
    const angle = (hue * Math.PI) / 180;
    bin.weight += chroma;
    bin.x += Math.cos(angle) * chroma;
    bin.y += Math.sin(angle) * chroma;
    bin.s += (chroma / max) * chroma;
  }
  const best = bins.reduce((a, b) => (b.weight > a.weight ? b : a));
  if (!pixels || best.weight / pixels < 0.02) return null;
  const hue = Math.round((Math.atan2(best.y, best.x) * 180) / Math.PI + 360) % 360;
  const saturation = Math.round(Math.min(0.75, Math.max(0.3, best.s / best.weight)) * 100);
  return `hsl(${hue} ${saturation}% 50%)`;
}
