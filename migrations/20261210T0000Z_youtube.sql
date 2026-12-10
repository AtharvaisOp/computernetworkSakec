-- WS-F: YouTube API data is display-only and is never kept 28 days or more (the policy limit is 30).
-- The Worker's daily cron (refreshYouTube in worker.mts) refreshes picked videos and deletes the rest.
-- `video` and `search_cache` are left out of backups for the same reason (scripts/db/db.cts).
CREATE TABLE video (
  yt_video_id text PRIMARY KEY,
  title text NOT NULL,
  channel text NOT NULL,
  duration_s integer,
  made_for_kids boolean,          -- policy III.E.4.j: looked up for every video the app shows
  embeddable boolean,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX video_fetched ON video (fetched_at);

-- YouTube search results, unmodified and in YouTube's order, shared by everyone who searches the same text.
CREATE TABLE search_cache (
  query_norm text PRIMARY KEY,
  results jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX search_cache_fetched ON search_cache (fetched_at);

-- A student's own pick for one topic of a saved syllabus: first-party data, made by a person.
CREATE TABLE syllabus_pick (
  syllabus_id uuid NOT NULL REFERENCES saved_syllabus(id) ON DELETE CASCADE,
  item smallint NOT NULL CHECK (item >= 0),
  yt_video_id text NOT NULL CHECK (yt_video_id ~ '^[A-Za-z0-9_-]{11}$'),
  picked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (syllabus_id, item)
);
