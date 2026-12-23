/** Which sections are folded on a board, remembered per browser (item id → folded). */
const KEY = (boardId: number) => `colony.board.${boardId}.collapsed`;

export function storedCollapsed(boardId: number): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(KEY(boardId)) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

export const storeCollapsed = (boardId: number, collapsed: Record<string, boolean>) =>
  localStorage.setItem(KEY(boardId), JSON.stringify(collapsed));
