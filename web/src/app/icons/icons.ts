/** Where an icon reference (`di:plex.svg`, `/uploads/…`, `https://…`) is loaded from. */
export function iconSrc(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const m = /^(di|sh|si):([a-z0-9][a-z0-9._-]*\.(?:svg|png|webp))$/.exec(ref);
  if (m) return `/icons/${m[1]}/${m[2]}`;
  if (/^\/uploads\/[0-9a-f]{64}\.(png|jpe?g|webp|gif)$/.test(ref)) return ref;
  if (/^https?:\/\//i.test(ref)) return ref;
  return null;
}

export const ICON_SIZES = { sm: 16, md: 20, lg: 28 } as const;

export const ICON_SETS = [
  { id: 'di', name: 'Dashboard Icons' },
  { id: 'sh', name: 'selfh.st' },
  { id: 'si', name: 'Simple Icons' },
] as const;
