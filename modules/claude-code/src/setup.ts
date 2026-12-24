/**
 * What Claude Code needs to report to Colony. One address and one token per computer or cloud
 * environment; the token can only send to this module.
 */

export interface Target {
  /** Colony's address as Claude Code reaches it, like https://colony.example. */
  colony: string;
  /** The address made for this computer (sdk.inbox). */
  id: string;
  token: string;
}

const HEADER = 'X-Colony-Token';
const HOOKS = [
  'UserPromptSubmit',
  'Notification',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SessionEnd',
];

const inbox = (t: Target) => `${t.colony}/api/v1/inbox/${t.id}`;

/** Events for tokens and tools. No prompts, answers or file contents: that is the default. */
export function telemetry(t: Target): Record<string, string> {
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_METRICS_EXPORTER: 'none',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_ENDPOINT: inbox(t),
    OTEL_EXPORTER_OTLP_HEADERS: `${HEADER}=${t.token}`,
    OTEL_METRICS_INCLUDE_REPOSITORY: 'true',
    OTEL_METRICS_INCLUDE_ACCOUNT_UUID: 'false',
  };
}

/** For a cloud environment's "Environment variables" box. */
export const envLines = (t: Target) =>
  Object.entries(telemetry(t))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

/** For ~/.claude/settings.json on a computer. */
export function userSettings(t: Target, windows: boolean) {
  const hook = {
    type: 'http',
    url: `${inbox(t)}/hook`,
    headers: { [HEADER]: t.token },
    timeout: 5,
  };
  return {
    env: telemetry(t),
    hooks: Object.fromEntries(HOOKS.map((h) => [h, [{ hooks: [hook] }]])),
    // The plan's limits are only given to the status line. Colony answers with a line to show.
    statusLine: {
      type: 'command',
      command: `${windows ? 'curl.exe' : 'curl'} -s -m 3 -H "${HEADER}: ${t.token}" -H "Content-Type: application/json" --data-binary "@-" ${inbox(t)}/status`,
    },
  };
}

export const settingsText = (t: Target, windows: boolean) =>
  JSON.stringify(userSettings(t, windows), null, 2);

/** To paste into Claude Code itself, which then merges the settings. */
export const request = (t: Target, windows: boolean) =>
  `Please add these settings to my user settings file (${windows ? '%USERPROFILE%\\.claude\\settings.json' : '~/.claude/settings.json'}), so that Claude Code reports to my Colony dashboard. Keep everything that is already there: add the "env" entries, and add each hook next to any I already have for that event. If I already have a "statusLine", don't replace it; tell me instead. Check that the file is still valid JSON, then remind me to restart Claude Code.

${settingsText(t, windows)}`;

/** What was typed, as an origin; null when it is no web address. */
export function originOf(text: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
    return u.username || u.password ? null : u.origin;
  } catch {
    return null;
  }
}

/** An address that only works at home, so that a cloud session can't reach it. */
export function isPrivate(origin: string): boolean {
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
  return (
    !/[.:]/.test(host) ||
    /\.(local|lan|home|internal|home\.arpa)$/.test(host) ||
    /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(
      host,
    ) ||
    /^(::1$|f[cd]|fe80)/.test(host)
  );
}
