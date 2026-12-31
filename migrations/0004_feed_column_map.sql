-- Column mapping: the client's column name -> the Google field it holds, per feed.
-- Uploaded rows stay as they were; the mapping is applied when the feed runs, so it can change any time.
ALTER TABLE feeds ADD COLUMN column_map jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Each run keeps the mapping it used, so its "before" values stay right after the mapping changes.
ALTER TABLE runs ADD COLUMN column_map jsonb NOT NULL DEFAULT '{}'::jsonb;
