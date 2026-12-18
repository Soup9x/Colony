/** Types for manifest.json. Must stay in sync with ../schema/manifest.schema.json. */

export type JsonSchemaObject = { type: 'object'; [k: string]: unknown };

export interface ManifestPermissions {
  /** Hostnames (optionally `*.` wildcard, `:port`) or "integration". */
  network?: string[];
  secrets?: boolean;
  actions?: boolean;
  devices?: 'read' | 'write';
  agentCollectors?: string[];
  /** `sdk.checks`: the core checks URLs for you (up/down, timings; never the response). */
  checks?: boolean;
}

export interface ManifestWidget {
  id: string;
  name: string;
  description?: string;
  element: string;
  sizes: string[];
  optionsSchema?: JsonSchemaObject;
  integrationTypes?: string[];
  data?: { provider: string; intervalSec?: number; staleAfterSec?: number };
}

export interface ManifestPage {
  id: string;
  title: string;
  element: string;
  nav?: boolean;
  icon?: string;
}

export interface ManifestAction {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  target: 'none' | 'device' | 'container' | 'integration';
  confirm?: boolean;
  paramsSchema?: JsonSchemaObject;
}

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
    modules?: Record<string, string>;
    collectors?: Record<string, string>;
  };
  provides?: string[];
  consumes?: string[];
  resources?: { memoryMb?: number };
  settingsSchema?: JsonSchemaObject;
  widgets?: ManifestWidget[];
  pages?: ManifestPage[];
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
