-- Steam and Xbox only tell how long a game was played in all. What was added between two looks is
-- kept per day here. Times are Unix milliseconds.
CREATE TABLE accounts (
  -- '<source>:<their id>'
  id text PRIMARY KEY,
  source text NOT NULL,
  name text NOT NULL,
  -- The first look: nothing before it is known by day.
  since bigint NOT NULL,
  read_at bigint NOT NULL
);

CREATE TABLE games (
  account text NOT NULL,
  game text NOT NULL,
  name text NOT NULL,
  art text,
  -- The counter as it was at the last look.
  minutes integer NOT NULL,
  -- When the counter last moved, or was first seen.
  counted_at bigint NOT NULL,
  PRIMARY KEY (account, game)
);

CREATE TABLE played (
  account text NOT NULL,
  game text NOT NULL,
  -- 'YYYY-MM-DD' in Colony's time zone.
  day text NOT NULL CHECK (day ~ '^\d{4}-\d\d-\d\d$'),
  minutes integer NOT NULL CHECK (minutes > 0),
  PRIMARY KEY (account, game, day)
);
CREATE INDEX played_day ON played (day);
