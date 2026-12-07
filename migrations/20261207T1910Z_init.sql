-- WS-B initial D1 schema: content hierarchy, content items, users and progress.
-- Content tables keep queryable columns plus `data`: the rest of the record exactly as the
-- app uses it today, so seeding from the compiled content round-trips without loss.
-- Later tables (jobs, drafts, concepts, videos, review queue) arrive in their own migrations.

CREATE TABLE app_user (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','reviewer','admin')),
  created_at INTEGER NOT NULL
);

CREATE TABLE session (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- ── Catalogue: Institute → Branch → Subject → Syllabus version → Module → Topic ──
CREATE TABLE institute (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  university TEXT NOT NULL
);

CREATE TABLE branch (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id),
  name TEXT NOT NULL
);

CREATE TABLE subject (
  id TEXT PRIMARY KEY,                -- legacy subject id: 'cn', 'cd'
  branch_id TEXT NOT NULL REFERENCES branch(id),
  name TEXT NOT NULL,
  semester INTEGER
);

CREATE TABLE syllabus_version (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES subject(id),
  label TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('seed','paste','pdf')),
  status TEXT NOT NULL CHECK (status IN ('draft','in_review','published','rejected')),
  visibility TEXT NOT NULL CHECK (visibility IN ('public','private')),
  owner_user_id TEXT REFERENCES app_user(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE module (
  id TEXT PRIMARY KEY,                -- legacy module id: 'm3', 'cd-m1'
  syllabus_version_id TEXT NOT NULL REFERENCES syllabus_version(id),
  number INTEGER NOT NULL,
  name TEXT NOT NULL,
  marks REAL,
  data TEXT NOT NULL CHECK (json_valid(data)),  -- weight, practice, labels, stages, revisionOnly
  UNIQUE (syllabus_version_id, number)
);

CREATE TABLE topic (
  module_id TEXT NOT NULL REFERENCES module(id),
  ordinal INTEGER NOT NULL,
  code TEXT NOT NULL,                 -- '3.1': matches lecture topicIds and progress keys
  title TEXT NOT NULL,
  PRIMARY KEY (module_id, ordinal),
  UNIQUE (module_id, code)
);

-- ── Playlists ──
CREATE TABLE playlist (
  id TEXT PRIMARY KEY,
  syllabus_version_id TEXT NOT NULL REFERENCES syllabus_version(id),
  kind TEXT NOT NULL CHECK (kind IN ('public','private','fork')),
  owner_user_id TEXT REFERENCES app_user(id),
  forked_from TEXT REFERENCES playlist(id)
);

CREATE TABLE playlist_section (
  playlist_id TEXT NOT NULL REFERENCES playlist(id),
  module_id TEXT NOT NULL REFERENCES module(id),
  ordinal INTEGER NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (playlist_id, module_id, ordinal)
);

CREATE TABLE playlist_item (
  playlist_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  section_ordinal INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),  -- the Lecture object
  provenance TEXT CHECK (provenance IS NULL OR json_valid(provenance)),  -- curator's source row and evidence
  legacy_uid TEXT GENERATED ALWAYS AS (json_extract(data, '$.uid')) VIRTUAL,
  yt_video_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.id')) VIRTUAL,
  PRIMARY KEY (playlist_id, module_id, section_ordinal, ordinal),
  FOREIGN KEY (playlist_id, module_id, section_ordinal)
    REFERENCES playlist_section(playlist_id, module_id, ordinal)
);
CREATE UNIQUE INDEX playlist_item_legacy_uid ON playlist_item(playlist_id, legacy_uid);

-- ── Study content ──
CREATE TABLE deck (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES subject(id),
  ordinal INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data))   -- module, title, requires (cards live in `card`)
);

CREATE TABLE card (
  id TEXT PRIMARY KEY,                -- legacy card id: 'm3-01', 'cd-fundamentals-01'
  subject_id TEXT NOT NULL REFERENCES subject(id),
  kind TEXT NOT NULL CHECK (kind IN ('quiz','recall','quick')),
  deck_id TEXT REFERENCES deck(id),
  ordinal INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  CHECK ((kind = 'recall') = (deck_id IS NOT NULL))
);

CREATE TABLE revision_concept (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES subject(id),
  ordinal INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data))   -- module, syllabus, title, note, checklist
);

CREATE TABLE topic_note (
  module_id TEXT NOT NULL REFERENCES module(id),
  code TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),  -- summary, formula, diagram, question, answer
  PRIMARY KEY (module_id, code),
  FOREIGN KEY (module_id, code) REFERENCES topic(module_id, code)
);

CREATE TABLE exam (
  code TEXT PRIMARY KEY,
  ordinal INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data))
);

-- ── Progress (WS-C fills these) ──
CREATE TABLE progress_doc (
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL CHECK (json_valid(json)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scope)
);

-- Append-only; card_id is not a foreign key because retired cards stay in history.
CREATE TABLE review_log (
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('Again','Hard','Good','Easy')),
  PRIMARY KEY (user_id, card_id, ts)
);
