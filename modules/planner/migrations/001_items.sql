-- To-dos, events and notes. Each belongs to one person (Colony's user id).
CREATE TABLE items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner text NOT NULL,
  owner_name text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('task', 'event', 'note')),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  -- What the clock in `tz` shows: 'YYYY-MM-DD' and 'HH:MM' (none: all day).
  day text CHECK (day ~ '^\d{4}-\d\d-\d\d$'),
  at text CHECK (at ~ '^\d\d:\d\d$'),
  tz text NOT NULL,
  -- How long: minutes with a time, days without.
  minutes integer NOT NULL DEFAULT 0 CHECK (minutes >= 0),
  days integer NOT NULL DEFAULT 1 CHECK (days >= 1),
  rrule text,
  -- Occurrences left out, and ones that were moved into an item of their own.
  skips text[] NOT NULL DEFAULT '{}',
  moved text[] NOT NULL DEFAULT '{}',
  parent uuid REFERENCES items (id) ON DELETE CASCADE,
  -- Minutes before the start; without a time, before the owner's reminder time that day.
  remind integer[] NOT NULL DEFAULT '{}',
  color text,
  pinned boolean NOT NULL DEFAULT false,
  shared boolean NOT NULL DEFAULT false,
  -- Of a single item; occurrences of repeating ones are in `done`.
  done_at timestamptz,
  -- The next reminder: when, and for which occurrence.
  next_at timestamptz,
  next_for text,
  -- Google Calendar: what is there is up to date when pushed_rev = rev.
  google_id text,
  -- Google's own time of our last change there, to know our own changes when they come back.
  google_updated text,
  rev integer NOT NULL DEFAULT 1,
  pushed_rev integer NOT NULL DEFAULT 0,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX items_owner ON items (owner, day);
CREATE INDEX items_next ON items (next_at) WHERE next_at IS NOT NULL;
CREATE UNIQUE INDEX items_google ON items (owner, google_id) WHERE google_id IS NOT NULL;

CREATE TABLE done (
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  occurrence text NOT NULL,
  done_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, occurrence)
);

-- One row per reminder. Written before it is sent, so that a restart neither loses nor repeats
-- one; a snoozed one is a new row with a later time.
CREATE TABLE alerts (
  id bigserial PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  owner text NOT NULL,
  occurrence text NOT NULL,
  fire_at timestamptz NOT NULL,
  sent_at timestamptz,
  channels integer,
  tries integer NOT NULL DEFAULT 0,
  seen_at timestamptz,
  UNIQUE (item_id, occurrence, fire_at)
);
CREATE INDEX alerts_unsent ON alerts (fire_at) WHERE sent_at IS NULL;
CREATE INDEX alerts_owner ON alerts (owner, fire_at);

-- A person's Google sign-in (the token itself is an encrypted secret).
CREATE TABLE accounts (
  owner text PRIMARY KEY,
  email text NOT NULL,
  -- The calendar Colony made there for its own items.
  calendar_id text NOT NULL,
  -- Other calendars to show.
  shown text[] NOT NULL DEFAULT '{}',
  sync_token text,
  -- Whether Google reminds of Colony's items too.
  popups boolean NOT NULL DEFAULT true,
  expired boolean NOT NULL DEFAULT false,
  problem text,
  synced_at timestamptz,
  connected_at timestamptz NOT NULL DEFAULT now()
);
