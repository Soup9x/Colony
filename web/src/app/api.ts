import type { Breakpoint, Pos } from '@colony/sdk/board';
import type { Background, BoardTheme } from './theme.js';

/**
 * Thin fetch wrapper for /api/v1. Sends the session cookie, the CSRF token on writes,
 * and turns error responses into ApiError with a stable machine code (for i18n).
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
    /** Extra data some errors carry (e.g. the current revision on a board conflict). */
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** One thing the server found wrong with what was sent: a JSON pointer ("/port") and why. */
export interface ApiIssue {
  path: string;
  message: string;
}

/**
 * The issues a rejected form came back with: `details.issues` on validation errors of
 * settings and integrations, `issues` on a request body that doesn't fit the route.
 */
export function issuesOf(err: unknown): ApiIssue[] {
  if (!(err instanceof ApiError)) return [];
  const list = (err.details as { issues?: unknown } | undefined)?.issues;
  if (!Array.isArray(list)) return [];
  return list.flatMap((i: { path?: unknown; message?: unknown } | null) =>
    i && typeof i.message === 'string'
      ? [{ path: typeof i.path === 'string' ? i.path : '', message: i.message }]
      : [],
  );
}

function errorOf(res: Response, json: Record<string, unknown>): ApiError {
  return new ApiError(
    res.status,
    String(json.error ?? 'unknown'),
    String(json.message ?? res.statusText),
    typeof json.retryAfter === 'number' ? json.retryAfter : undefined,
    json.details ?? (Array.isArray(json.issues) ? { issues: json.issues } : undefined),
  );
}

let csrfToken = '';
export const setCsrfToken = (token: string) => {
  csrfToken = token;
};

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-colony-csrf'] = csrfToken;
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) throw errorOf(res, json);
  if (typeof json.csrfToken === 'string') setCsrfToken(json.csrfToken);
  return json as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body: unknown = {}) => api<T>('POST', path, body);

/** Colony fetches a site's icon and keeps it as an upload; resolves to the upload's path. */
/** The site's icon (kept as an upload), else the library icon named like the app. */
export const iconFromSite = async (url: string, name?: string) =>
  (await post<{ url: string }>('/icons/from-site', { url, ...(name ? { name } : {}) })).url;
export const patch = <T>(path: string, body: unknown) => api<T>('PATCH', path, body);
export const put = <T>(path: string, body: unknown) => api<T>('PUT', path, body);
export const del = <T>(path: string) => api<T>('DELETE', path);

/** Send a file as the raw request body (module zips). */
export async function upload<T>(
  path: string,
  file: Blob,
  contentType = 'application/zip',
): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': contentType,
      'x-colony-csrf': csrfToken,
    },
    credentials: 'same-origin',
    body: file,
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) throw errorOf(res, json);
  return json as T;
}

// ---- API types (mirrors of the core's responses) ---------------------------------------

export type SessionState = 'ok' | 'mfa_required' | 'mfa_enroll' | 'password_change';
export type PublicUser = {
  id: string;
  username: string;
  role: 'admin' | 'viewer';
  twoFactorEnabled: boolean;
  mustChangePassword: boolean;
  /** False for an account made by an outside sign-in: it has no Colony password. */
  hasPassword?: boolean;
  /** How many passkeys the user has (only in /auth/me). */
  passkeys?: number;
};
/** When the session ends, in seconds from the answer (the server's clock may differ). */
export type SessionTimeout = { idleSec: number; endsInSec: number; maxEndsInSec: number | null };
export type Me = {
  user: PublicUser;
  state: SessionState;
  csrfToken: string;
  /** Only in /auth/me. */
  timeout?: SessionTimeout;
};
export type SessionItem = {
  id: string;
  username: string;
  current: boolean;
  pending: boolean;
  createdAt: string;
  lastSeenAt: string;
  endsAt: string;
  ip: string | null;
  userAgent: string | null;
};
export type SignInItem = {
  id: number;
  time: string;
  kind: 'sign_in' | 'second_factor' | 'sign_out' | 'session_ended';
  result: 'ok' | 'error' | 'denied';
  username: string | null;
  ip: string | null;
  method: string | null;
  reason: string | null;
  userAgent: string | null;
  pending: boolean;
  lockedForSec: number | null;
};
/** How this browser reaches Colony (GET /auth/connection). */
export type ConnectionInfo = {
  address: string;
  peer: string;
  forwarded: boolean;
  trusted: boolean;
  cloudflare: boolean;
};
/** Which outside sign-ins the sign-in page can offer. `access` is about this very visit. */
export type SignInOptions = {
  access: { email: string } | { problem: true } | null;
  ldap: boolean;
  radius: boolean;
};
export type SetupStatus = { setupComplete: boolean; wizardComplete: boolean };
export type Settings = {
  timezone: string;
  timeFormat: '24h' | '12h';
  dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD.MM.YYYY';
  temperatureUnit: 'C' | 'F';
  dataUnit: 'iec' | 'si';
  /** Ctrl/Cmd+K `!key words` shortcuts; `%s` in url takes the words. */
  bangs: Bang[];
  require2fa: boolean;
  sessionIdleMinutes: number;
  /** 0 = no limit. */
  sessionMaxHours: number;
  /** Admins only. */
  trustedProxies?: string[];
  /** Colony's own address for links in notifications; null = the one it was installed with. */
  linkAddress: string | null;
};

export interface Bang {
  key: string;
  name: string;
  url: string;
}

/** One Ctrl/Cmd+K result from GET /search. */
export interface SearchItem {
  kind: 'board' | 'playlist' | 'action' | 'device' | 'integration' | 'module';
  title: string;
  subtitle?: string;
  icon?: string;
  href?: string;
  actionId?: string;
  params?: Record<string, unknown>;
  target?: string;
  confirm?: boolean;
  paramsSchema?: JsonSchema;
  moduleId?: string;
}

export type Status = 'up' | 'degraded' | 'down' | 'unknown';
export type JsonSchema = {
  type?: string | string[];
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  /** Choices with labels: `oneOf: [{ const: 'tab', title: 'New tab' }, …]`. */
  oneOf?: { const?: unknown; title?: string }[];
  format?: string;
  writeOnly?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  /** A search box backed by the module's settings lookup of this name (SDK `lookups`). */
  'x-colony-lookup'?: string;
  /** Other fields a lookup result fills; typing in the box clears them. */
  'x-colony-lookup-fills'?: string[];
  /** On a `colony-icon` field: the sibling field holding the app's address, for "Use the site's icon". */
  'x-colony-icon-site'?: string;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
};
/** One result of a settings lookup (GET /lookups/<module>.<name>). */
export type LookupHit = {
  label: string;
  detail?: string;
  value: Record<string, string | number | boolean | null>;
};
export type PermissionItem = { key: string; label: string; caution?: string };
export type ModuleRunState = 'stopped' | 'starting' | 'running' | 'backoff' | 'failed';
export type ModuleView = {
  id: string;
  name: string;
  version: string;
  previousVersion: string | null;
  pendingVersion: string | null;
  state: 'enabled' | 'disabled' | 'pending_approval';
  source: 'registry' | 'upload' | 'dev';
  manifest: {
    id: string;
    name: string;
    description: string;
    author?: string;
    repo?: string;
    license?: string;
    settingsSchema?: JsonSchema;
  } & Record<string, unknown>;
  permissions: PermissionItem[];
  pendingPermissions: PermissionItem[];
  run: { state: ModuleRunState; reason: string | null; pid?: number; recentCrashes: number };
  canRollback: boolean;
  warnings: string[];
  settings: Record<string, unknown>;
  secretSettings: Record<string, boolean>;
  installedAt: string;
  updatedAt: string;
};
export type CatalogEntry = {
  id: string;
  name: string;
  description: string;
  icon?: string;
  repo?: string;
  official: boolean;
  latest: string;
  /** Newest first. */
  versions: { version: string; changes?: string; publishedAt?: string }[];
  /** False: no version of it runs on this Colony (`blocked` says why). */
  installable: boolean;
  /** The newest version, when this Colony can't run it. */
  blocked: { version: string; reasons: string[] } | null;
  /** What `latest` may do; null when the list doesn't say. */
  permissions: PermissionItem[] | null;
  newPermissions: PermissionItem[];
  notes: string[];
  installedVersion: string | null;
  updateAvailable: boolean;
};
/** How the module marketplace is doing (GET /modules/catalog). */
export type MarketplaceStatus = {
  state: 'checking' | 'off' | 'no_key' | 'ok' | 'unavailable' | 'refused';
  detail: string | null;
  checkedAt: string | null;
};
export type ModuleLog = {
  id: number;
  time: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  data: Record<string, unknown> | null;
};
export type Job = {
  id: string;
  queue: string;
  owner: string;
  title: string;
  state: 'queued' | 'active' | 'retry' | 'completed' | 'failed' | 'cancelled';
  progress: number | null;
  message: string | null;
  attempts: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};
export type ActivityItem = {
  id: number;
  time: string;
  actorType: string;
  actorId: string | null;
  action: string;
  subject: string | null;
  result: 'ok' | 'error' | 'denied';
  details: Record<string, unknown>;
  ip: string | null;
};

// ---- boards -------------------------------------------------------------------------------

export type { Breakpoint, Pos };

export interface ItemAppearance {
  showTitle?: boolean;
  icon?: string | null;
  iconSize?: 'sm' | 'md' | 'lg';
  card?: 'solid' | 'transparent';
  border?: boolean;
  accent?: string | null;
  badge?: 'dot' | 'pill' | 'none';
}

export interface BoardItem {
  id: string;
  parentId: string | null;
  kind: 'widget' | 'section';
  widget?: string | null;
  title?: string | null;
  options: Record<string, unknown>;
  appearance: ItemAppearance;
  layout: { lg: Pos; md?: Pos; sm?: Pos };
  collapsed: boolean;
  /** Widgets: the bound integration. */
  integrationId?: number | null;
}

export interface BoardSummary {
  id: number;
  slug: string;
  name: string;
  icon: string | null;
  isDefault: boolean;
  public: boolean;
  /** Only admins and people given access see it. */
  restricted?: boolean;
  /** The signed-in user may change it (absent on a kiosk, where nobody can). */
  canEdit?: boolean;
  revision: number;
  updatedAt: string;
}

/** Boards shown one after the other; only those the signed-in user may see. */
export interface Playlist {
  id: number;
  name: string;
  items: { boardId: number; seconds: number }[];
}

/** A tab in full screen that can be controlled from the remote (`GET /screens`). */
export interface Screen {
  id: string;
  /** Empty: none given. */
  name: string;
  browser: string | null;
  system: string | null;
  width: number;
  height: number;
  boardId: number | null;
  playlist: { id: number; name: string; position: number; count: number; paused: boolean } | null;
  /** Set when someone else is signed in on it (admins see everyone's). */
  username: string | null;
}

export type BoardLevel = 'view' | 'edit';

/** Who may see and change a board. Admins always can and aren't listed. */
export interface BoardAccess {
  restricted: boolean;
  public: boolean;
  users: { id: string; username: string; level: BoardLevel | null }[];
}

export interface BoardOptions {
  title?: string | null;
  favicon?: string | null;
  columns?: number;
  header?: boolean;
  clock?: boolean;
  customLayouts?: ('md' | 'sm')[];
}

export interface BoardDoc extends BoardSummary {
  options: BoardOptions;
  theme: BoardTheme | null;
  background: Background | null;
  customCss: string;
  columns: Record<Breakpoint, number>;
  items: (BoardItem & { effective: Record<Breakpoint, Pos> })[];
}

export interface WidgetType {
  key: string;
  moduleId: string;
  moduleName?: string;
  moduleDescription?: string;
  id: string;
  name: string;
  description?: string;
  element: string;
  sizes: string[];
  optionsSchema?: JsonSchema;
  /** Integration types it can bind to: own type ids or `<module>.<type>`. */
  integrationTypes?: string[];
  /** With none chosen it shows all of them. */
  combinesIntegrations?: boolean;
  /** Has a data provider: the hub pushes data on `widget:<board>:<item>`. */
  data?: { provider: string; intervalSec?: number; staleAfterSec?: number };
  /** Shows live video: the element gets `context.playVideo`. */
  video?: { provider: string };
  /** Manifest defaults; an item's own appearance wins. */
  appearance?: { showTitle?: boolean; card?: 'solid' | 'transparent'; border?: boolean };
  script: string;
}

// ---- integrations ---------------------------------------------------------------------------

export type StatusState = 'up' | 'degraded' | 'down' | 'unknown';

export interface IntegrationType {
  key: string;
  moduleId: string;
  id: string;
  name: string;
  icon: string | null;
  configSchema: JsonSchema;
}

export interface Integration {
  id: number;
  type: string;
  typeName: string;
  moduleId: string;
  name: string;
  config: Record<string, unknown>;
  /** Secret fields → whether a value is stored. */
  secrets: Record<string, boolean>;
  deviceId: number | null;
  available: boolean;
  status: { state: StatusState; reason: string | null; checkedAt: string | null };
  usedBy: number;
}

export interface TestResult {
  state: StatusState;
  reason: string | null;
}
