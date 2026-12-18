-- Runs in the module's own schema (mod_hello) as its own database role.
CREATE TABLE greetings (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  greeted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX greetings_name ON greetings (name);
