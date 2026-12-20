-- Feeds belong to a workspace. Source files live under FEEDS_DATA_DIR/<id>/ for now.
CREATE TABLE feeds (
  id           text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]{3,64}$'),
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  name         text NOT NULL,
  channel      text NOT NULL,
  country      text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feeds_workspace_idx ON feeds (workspace_id);
