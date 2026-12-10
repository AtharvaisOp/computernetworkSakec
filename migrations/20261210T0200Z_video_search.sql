-- WS-F slice 2: who ran an uncached YouTube search and when, for the per-student daily limit.
-- First-party data, kept two days (the Worker's daily cron deletes older rows).
CREATE TABLE video_search (
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  searched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX video_search_user ON video_search (user_id, searched_at);
