-- Feed data in the database: imports (CSV uploads), checks, draft + published rules, runs.

ALTER TABLE feeds
  ADD COLUMN checks        jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN draft_rules   jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN draft_lookups jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN draft_updated_at timestamptz,
  -- Secret part of the public feed URL Google Merchant Center fetches.
  ADD COLUMN export_token  text NOT NULL UNIQUE
    DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  ADD COLUMN created_by    uuid REFERENCES users (id) ON DELETE SET NULL;

CREATE TABLE feed_imports (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feed_id    text NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
  filename   text,
  columns    text[] NOT NULL,
  row_count  integer NOT NULL CHECK (row_count >= 0),
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feed_imports_feed_idx ON feed_imports (feed_id, created_at DESC);

-- Rows kept apart so listing imports never loads them. Source rows are never changed.
CREATE TABLE feed_import_rows (
  import_id uuid PRIMARY KEY REFERENCES feed_imports (id) ON DELETE CASCADE,
  rows      jsonb NOT NULL
);

-- Every publish is a numbered, immutable version.
CREATE TABLE rule_versions (
  feed_id      text NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
  version      integer NOT NULL CHECK (version > 0),
  rules        jsonb NOT NULL,
  lookups      jsonb NOT NULL,
  note         text,
  published_by uuid REFERENCES users (id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (feed_id, version)
);

CREATE TABLE runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feed_id      text NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
  import_id    uuid NOT NULL REFERENCES feed_imports (id) ON DELETE CASCADE,
  rule_version integer,
  status       text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
  trigger      text NOT NULL CHECK (trigger IN ('import', 'publish', 'manual', 'restore', 'seed')),
  created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  error        text,
  counts       jsonb,
  audit        jsonb
);
CREATE INDEX runs_feed_idx ON runs (feed_id, created_at DESC);
CREATE INDEX runs_pending_idx ON runs (created_at) WHERE status IN ('queued', 'running');

CREATE TABLE run_outputs (
  run_id       uuid PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  rows         jsonb NOT NULL,
  source_index integer[] NOT NULL
);
