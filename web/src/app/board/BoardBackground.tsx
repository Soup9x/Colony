import { backgroundStyle, type Background } from '../theme.js';

/** The board's background (solid, gradient or image with blur and dim), fixed behind it. */
export function BoardBackground({ background }: { background: Background | null }) {
  const style = backgroundStyle(background);
  if (!style || !background) return null;
  const blur = background.kind === 'image' ? (background.blur ?? 0) : 0;
  return (
    <div className="colony-board-bg" aria-hidden="true">
      <div
        className="colony-board-bg-image"
        style={{
          ...style,
          // Blur softens the edges too: bleed past them so no rim shows.
          ...(blur ? { filter: `blur(${blur}px)`, inset: `${-blur * 2}px` } : {}),
        }}
      />
      {background.dim ? (
        <div className="colony-board-bg-dim" style={{ opacity: background.dim }} />
      ) : null}
    </div>
  );
}
