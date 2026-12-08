-- WS-B initial Postgres schema (Render Postgres, reached from the Worker through Hyperdrive).
-- Every row has a generated uuid. Human keys ('cn', 'm3', 'm3-l01', '3.1') are slug columns with
-- unique indexes scoped to their parent, so nothing in the schema names a particular subject.
-- `data` holds the rest of each record exactly as the app uses it, so seeding round-trips.

CREATE TABLE app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_sub text NOT NULL UNIQUE,
  role text NOT NULL DEFAULT 'student' CHECK (role IN ('student','reviewer','admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Catalogue: Institute → Branch → Subject → Syllabus version → Module → Topic ──
CREATE TABLE institute (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  university text NOT NULL
);

CREATE TABLE branch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id uuid NOT NULL REFERENCES institute(id),
  slug text NOT NULL,
  name text NOT NULL,
  UNIQUE (institute_id, slug)
);

CREATE TABLE subject (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branch(id),
  slug text NOT NULL,                 -- legacy subject id: 'cn', 'cd'
  name text NOT NULL,
  semester smallint,
  UNIQUE (branch_id, slug)
);

CREATE TABLE syllabus_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES subject(id),
  label text NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('seed','paste','pdf')),
  status text NOT NULL CHECK (status IN ('draft','in_review','published','rejected')),
  visibility text NOT NULL CHECK (visibility IN ('public','private')),
  owner_user_id uuid REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE module (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  syllabus_version_id uuid NOT NULL REFERENCES syllabus_version(id),
  slug text NOT NULL,                 -- legacy module id: 'm3', 'cd-m1'
  number smallint NOT NULL,
  name text NOT NULL,
  marks double precision,
  data jsonb NOT NULL,                -- weight, practice, labels, stages, revisionOnly
  UNIQUE (syllabus_version_id, slug),
  UNIQUE (syllabus_version_id, number)
);

CREATE TABLE topic (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_id uuid NOT NULL REFERENCES module(id),
  ordinal smallint NOT NULL,
  code text NOT NULL,                 -- '3.1': matches lecture topicIds and progress keys
  title text NOT NULL,
  UNIQUE (module_id, ordinal),
  UNIQUE (module_id, code)
);

-- ── Playlists ──
CREATE TABLE playlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  syllabus_version_id uuid NOT NULL REFERENCES syllabus_version(id),
  kind text NOT NULL CHECK (kind IN ('public','private','fork')),
  owner_user_id uuid REFERENCES app_user(id),
  forked_from uuid REFERENCES playlist(id)
);

CREATE TABLE playlist_section (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  playlist_id uuid NOT NULL REFERENCES playlist(id),
  module_id uuid NOT NULL REFERENCES module(id),
  ordinal smallint NOT NULL,
  name text NOT NULL,
  UNIQUE (playlist_id, module_id, ordinal),
  UNIQUE (id, playlist_id)            -- target of playlist_item's consistency key
);

CREATE TABLE playlist_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  playlist_id uuid NOT NULL,
  section_id uuid NOT NULL,
  ordinal smallint NOT NULL,
  data jsonb NOT NULL,                -- the Lecture object
  provenance jsonb,                   -- curator's source row and evidence
  legacy_uid text GENERATED ALWAYS AS (data->>'uid') STORED,
  yt_video_id text GENERATED ALWAYS AS (data->>'id') STORED,
  UNIQUE (section_id, ordinal),
  UNIQUE (playlist_id, legacy_uid),
  FOREIGN KEY (section_id, playlist_id) REFERENCES playlist_section(id, playlist_id)
);
CREATE INDEX playlist_item_video ON playlist_item (yt_video_id);

-- ── Study content ──
CREATE TABLE deck (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES subject(id),
  slug text NOT NULL,
  ordinal smallint NOT NULL,
  data jsonb NOT NULL,                -- module, title, requires (cards live in `card`)
  UNIQUE (subject_id, slug)
);

CREATE TABLE card (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES subject(id),
  slug text NOT NULL,                 -- legacy card id: 'm3-01', 'cd-fundamentals-01'
  kind text NOT NULL CHECK (kind IN ('quiz','recall','quick')),
  deck_id uuid REFERENCES deck(id),
  ordinal smallint NOT NULL,
  data jsonb NOT NULL,
  UNIQUE (subject_id, slug),
  CHECK ((kind = 'recall') = (deck_id IS NOT NULL))
);

CREATE TABLE revision_concept (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES subject(id),
  slug text NOT NULL,
  ordinal smallint NOT NULL,
  data jsonb NOT NULL,                -- module, syllabus, title, note, checklist
  UNIQUE (subject_id, slug)
);

CREATE TABLE topic_note (
  topic_id uuid PRIMARY KEY REFERENCES topic(id),
  data jsonb NOT NULL                 -- summary, formula, diagram, question, answer
);

CREATE TABLE exam (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branch(id),
  semester smallint NOT NULL,
  slug text NOT NULL,                 -- exam code: 'C.N.'
  ordinal smallint NOT NULL,
  data jsonb NOT NULL,
  UNIQUE (branch_id, semester, slug)
);

-- ── Progress (WS-A stores the document; WS-C fills review_log) ──
CREATE TABLE progress_doc (
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  scope text NOT NULL,
  version integer NOT NULL,           -- the ETag: bumped on every write
  json jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, scope)
);

-- Append-only; card_slug is not a foreign key because retired cards stay in history.
CREATE TABLE review_log (
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  card_slug text NOT NULL,
  ts bigint NOT NULL,                 -- epoch ms, as the recall model records it
  rating text NOT NULL CHECK (rating IN ('Again','Hard','Good','Easy')),
  PRIMARY KEY (user_id, card_slug, ts)
);
