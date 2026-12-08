-- WS-D: a student's resolved syllabus, saved only when they press Save. The report holds the parsed phrases
-- and their catalogue matches (validated by the Worker); the original text or PDF is never stored.
CREATE TABLE saved_syllabus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX saved_syllabus_user ON saved_syllabus (user_id, created_at DESC);
