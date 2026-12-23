import type { Format, Json } from './module.ts';

/**
 * What the shell gives a module's custom elements (types only: `frontend.js` runs in the
 * browser and imports nothing from the SDK at runtime).
 */

export interface ActionRunResult {
  status: string;
  message: string | null;
  data?: unknown;
}

/** Every element's `context`. */
export interface ElementContext {
  format: Format;
  t(key: string, vars?: Record<string, unknown>): string;
  navigate(to: string): void;
  /** Viewers and kiosk boards: no `runAction`; hide buttons that would change things. */
  readOnly?: boolean;
  /** Run an action (asks for confirmation when the action needs it). Absent when read-only. */
  runAction?(
    key: string,
    target: string | null,
    params?: Record<string, unknown>,
  ): Promise<ActionRunResult>;
  /**
   * Run one of the module's actions that every signed-in user may run (`access: 'user'`), as
   * this user (API revision 12). Viewers have it too; absent when signed out.
   */
  runUserAction?(key: string, params?: Record<string, unknown>): Promise<ActionRunResult>;
}

/** A widget element's `context`. */
export interface WidgetElementContext extends ElementContext {
  widgetId: string;
  boardId: number;
  /**
   * Ask this widget's data provider for something else than its regular `data`, as the
   * signed-in user (API revision 7): the provider gets `params` as `ctx.params`. At most 10
   * strings of up to 300 characters. Absent when signed out (a public board).
   */
  load?<T = unknown>(params: Record<string, string>): Promise<T>;
  /**
   * Play the widget's live video (manifest widgets[].video, API revision 14) in this `<video>`,
   * without sound. It connects again by itself, and pauses while nobody can see it. Call `stop`
   * when the element goes away. Also there when signed out.
   */
  playVideo?(video: VideoElement, onState: (state: VideoState) => void): { stop(): void };
}

/** What `context.playVideo` needs: a `<video>` element (this package doesn't use DOM types). */
export interface VideoElement {
  muted: boolean;
  src: string;
  play(): Promise<void>;
}

/** How `context.playVideo` is doing. */
export type VideoState =
  | { state: 'connecting' | 'playing' }
  /** It tries again by itself. `message` says what is wrong. */
  | { state: 'retrying'; message: string }
  /**
   * It won't play here. `format`: this browser can't play the camera's video. `remote`: Colony
   * was opened through Cloudflare, whose terms don't allow video. Show still pictures instead.
   */
  | { state: 'unavailable'; reason: 'format' | 'remote' };

/** An item a page adds to a board through `context.boards.addItems`. */
export interface NewBoardItem {
  /** A name for this item within the request, so later items can say `parent: ref`. */
  ref?: string;
  /** `ref` of a section added in the same request, or an existing section's id. */
  parent?: string;
  kind: 'widget' | 'section';
  /** `<module>.<widget>` */
  widget?: string;
  title?: string | null;
  options?: Record<string, Json>;
  /** Size in grid cells; clamped to the container. */
  w: number;
  h: number;
}

export interface BoardSummaryInfo {
  id: number;
  slug: string;
  name: string;
  isDefault: boolean;
}

/**
 * What a device section element (manifest.deviceSections) gets as `context`. It also gets
 * `deviceId`, and `data` (the result of its `provider`, refreshed every 30 s) when it has one.
 */
export interface DeviceSectionContext extends ElementContext {
  deviceId: number;
  /**
   * Ask this element's data provider for something else than its regular `data` (one item's
   * details, another time range): the provider gets `params` as `ctx.params`. At most 10
   * strings of up to 300 characters.
   */
  load<T = unknown>(params: Record<string, string>): Promise<T>;
  /** The device as the core stores it. */
  device: {
    id: number;
    name: string;
    typeId: string | null;
    address: string | null;
    agentId: string | null;
    tags: string[];
  };
}

/** A page element's `context` (manifest.pages; `/m/<module>/<page>`). */
export interface PageElementContext extends ElementContext {
  /**
   * Fetch the page's `data` now (manifest pages[].data), e.g. after an action. The element
   * gets it as its `data` property, also every `intervalSec` on its own.
   */
  refresh?(): void;
  /**
   * Ask this element's data provider for something else than its regular `data` (one item's
   * details, another time range): the provider gets `params` as `ctx.params`. At most 10
   * strings of up to 300 characters.
   */
  load<T = unknown>(params: Record<string, string>): Promise<T>;
  /** Admins only: boards, in the admin's own session. */
  boards?: {
    list(): Promise<BoardSummaryInfo[]>;
    widgetTypes(): Promise<{ key: string; moduleId: string; name: string; sizes: string[] }[]>;
    /** Append items below what's on the board (by id or slug). */
    addItems(
      board: number | string,
      items: NewBoardItem[],
    ): Promise<{ boardId: number; slug: string; added: number }>;
  };
}
