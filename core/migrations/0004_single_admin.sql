-- Colony has exactly one admin (SPEC: Access). A unique partial index makes a second admin
-- impossible, which also closes the race of two browsers finishing setup at the same time.
CREATE UNIQUE INDEX "users_single_admin" ON "core"."users" ("role") WHERE "role" = 'admin';
