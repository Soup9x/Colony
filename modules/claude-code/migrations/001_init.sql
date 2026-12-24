-- One row per Claude Code session: what is known of it now (the shape is in src/sessions.ts).
CREATE TABLE sessions (
  key text PRIMARY KEY,
  at timestamptz NOT NULL,
  data jsonb NOT NULL
);
CREATE INDEX sessions_at ON sessions (at);

-- One row per request to Claude, for the usage. The id makes a batch that is sent again harmless.
CREATE TABLE requests (
  id text PRIMARY KEY,
  at timestamptz NOT NULL,
  session text NOT NULL,
  project text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  input bigint NOT NULL DEFAULT 0,
  output bigint NOT NULL DEFAULT 0,
  cache_read bigint NOT NULL DEFAULT 0,
  cache_write bigint NOT NULL DEFAULT 0,
  -- Claude Code's own estimate, in millionths of a US dollar.
  cost bigint NOT NULL DEFAULT 0
);
CREATE INDEX requests_at ON requests (at);
