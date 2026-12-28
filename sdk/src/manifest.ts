/** Types for manifest.json. Must stay in sync with ../schema/manifest.schema.json. */

export type JsonSchemaObject = { type: 'object'; [k: string]: unknown };

export interface ManifestPermissions {
  /** Hostnames (optionally `*.` wildcard, `:port`) or "integration". */
  network?: string[];
  secrets?: boolean;
  actions?: boolean;
  devices?: 'read' | 'write';
  agentCollectors?: string[];
  /** `sdk.checks`: the core checks addresses for you (up/down, timings; never the response). */
  checks?: boolean;
  /** `sdk.attention`: everything that is wrong now, from the core and every module. */
  attention?: boolean;
  /** `sdk.inbox`: addresses of its own that other machines can send to (API revision 16). */
  inbox?: boolean;
}

export interface ManifestWidget {
  id: string;
  name: string;
  description?: string;
  element: string;
  sizes: string[];
  optionsSchema?: JsonSchemaObject;
  integrationTypes?: string[];
  /**
   * With no integration chosen, the widget gets every integration it accepts, as
   * `ctx.integrations` (API revision 8).
   */
  combinesIntegrations?: boolean;
  data?: { provider: string; intervalSec?: number; staleAfterSec?: number };
  /**
   * The widget shows live video: this provider in the backend's `videos` says from where, and
   * the element plays it with `context.playVideo` (API revision 14).
   */
  video?: { provider: string };
  /** How a new item looks until the admin changes it (e.g. app tiles have no title bar). */
  appearance?: { showTitle?: boolean; card?: 'solid' | 'transparent'; border?: boolean };
}

export interface ManifestPage {
  id: string;
  title: string;
  element: string;
  nav?: boolean;
  icon?: string;
  /** Only admins see it (tools such as bulk import). */
  admin?: boolean;
  /**
   * The element's `data`: the result of this provider in the backend's `pages`, refreshed
   * every `intervalSec` (default 15) while the page is open.
   */
  data?: { provider: string; intervalSec?: number };
}

/** A section on device pages (Devices → a device). The element gets `deviceId` and `context`. */
export interface ManifestDeviceSection {
  id: string;
  title: string;
  element: string;
  icon?: string;
  /** Only on devices of these types (`core.server`, `<moduleId>.<type>`). Default: all. */
  deviceTypes?: string[];
  /** Only on devices that have an agent. */
  agentOnly?: boolean;
  /** Key in the backend's `deviceSections`: its result is the element's `data`. */
  provider?: string;
  /** Takes the page's full width instead of sharing a row with other sections. */
  wide?: boolean;
}

/**
 * A column in the Devices list. The core draws the cells (text, with an optional bar) from
 * what the backend's `deviceColumns[provider]` returns; columns can share a provider.
 */
export interface ManifestDeviceColumn {
  id: string;
  title: string;
  /** Key in the backend's `deviceColumns`. */
  provider: string;
  /** Hidden on narrow screens. */
  wide?: boolean;
}

export interface ManifestAction {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  target: 'none' | 'device' | 'container' | 'integration';
  confirm?: boolean;
  /** Not offered by Ctrl+K: it only makes sense from the module's own elements. */
  hidden?: boolean;
  /** `false`: the actions log records each run, but not its parameters (private text). */
  logParams?: boolean;
  /**
   * `'user'`: every signed-in user may run it, viewers too (API revision 12); default: admins.
   * For a person's own data: check `ctx.actor`. Only with `target: 'none'`; it can't act on
   * agents, and the actions log keeps none of its parameters, message or data.
   */
  access?: 'admin' | 'user';
  paramsSchema?: JsonSchemaObject;
  /**
   * Can an admin put it in an automation (API revision 19)? Default: only when it isn't
   * `hidden` and needs no parameters. The form is drawn from `paramsSchema`, and may use
   * `x-colony-lookup`. An automation runs it without anyone there to confirm.
   */
  automations?: boolean;
  /**
   * For `target: 'container'`: a lookup of this module that finds one, for the automation
   * editor. Its results have a `value` of `{label, target}` (API revision 19).
   */
  targetLookup?: string;
}

/**
 * Counts the additions within `colonyApi: 1`. Raise it with every change to the module API
 * (contract.test.ts insists). A build from a clone has no version, but it always has this.
 */
export const API_REVISION = 19;

export interface Manifest {
  id: string;
  name: string;
  version: string;
  description: string;
  icon?: string;
  author?: string;
  repo?: string;
  license?: string;
  colonyApi: 1;
  permissions?: ManifestPermissions;
  requires?: {
    core?: string;
    /**
     * The lowest API_REVISION this module works with. Set it when you use something added to
     * the module API: an older Colony then says it's too old instead of failing.
     */
    apiRevision?: number;
    modules?: Record<string, string>;
    collectors?: Record<string, string>;
  };
  provides?: string[];
  consumes?: string[];
  resources?: { memoryMb?: number };
  settingsSchema?: JsonSchemaObject;
  widgets?: ManifestWidget[];
  pages?: ManifestPage[];
  deviceSections?: ManifestDeviceSection[];
  deviceColumns?: ManifestDeviceColumn[];
  integrationTypes?: { id: string; name: string; icon?: string; configSchema: JsonSchemaObject }[];
  deviceTypes?: { id: string; name: string; icon?: string; fieldsSchema?: JsonSchemaObject }[];
  events?: { type: string; description?: string; schema?: Record<string, unknown> }[];
  actions?: ManifestAction[];
  jobs?: { id: string; name: string; timeoutSec?: number; retries?: number }[];
  search?: boolean;
}

/** Files every package must contain, besides the optional ones. */
export const REQUIRED_PACKAGE_FILES = ['manifest.json', 'backend.js'] as const;
export const OPTIONAL_PACKAGE_FILES = [
  'frontend.js',
  'icon.svg',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
];
/** Optional folders. Anything else in a package is rejected. */
export const PACKAGE_DIRS = ['migrations/', 'assets/'];
