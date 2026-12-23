import { useEffect, useMemo, useState } from 'react';
import type { BoardDoc, WidgetType } from '../api.js';
import { iconSrc } from '../icons/icons.js';
import { storedCollapsed } from './collapsed.js';
import { previewOf, tileIcon, type PreviewTile } from './preview.js';

/** A board in miniature: every tile in its place, with its icon. Decorative. */
export function BoardPreview({
  board,
  widgets,
}: {
  board: BoardDoc;
  widgets: Map<string, WidgetType>;
}) {
  const p = useMemo(() => previewOf(board, storedCollapsed(board.id)), [board]);
  return (
    <div
      className={`board-preview-grid${p.cut ? ' is-cut' : ''}`}
      style={{
        ['--cols' as string]: p.columns,
        ['--rows' as string]: p.rows,
      }}
    >
      {p.tiles.map((tile) => (
        <Tile
          key={tile.item.id}
          tile={tile}
          type={tile.item.widget ? widgets.get(tile.item.widget) : undefined}
        />
      ))}
    </div>
  );
}

function Tile({ tile, type }: { tile: PreviewTile; type: WidgetType | undefined }) {
  const { item, filled } = tile;
  const { icon, glyph } = tileIcon(item, type);
  const src = iconSrc(icon);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  return (
    <span
      className={`board-preview-tile${item.kind === 'section' ? ' is-section' : ''}`}
      data-item={item.id}
      style={{
        ['--x' as string]: tile.x,
        ['--y' as string]: tile.y,
        ['--w' as string]: tile.w,
        ['--h' as string]: tile.h,
        ...(item.appearance.accent
          ? { ['--colony-color-accent' as string]: item.appearance.accent }
          : {}),
      }}
    >
      {filled ? null : src && !broken ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      ) : (
        <colony-icon name={glyph}></colony-icon>
      )}
    </span>
  );
}
