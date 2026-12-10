-- WS-A: jobs for the Render runner (design §6.3, §9 "Internal API"). The runner has no database access:
-- it claims jobs and saves step outputs only through the Worker's HMAC-signed /internal/* routes.
CREATE TABLE job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('concept_content','custom_syllabus')),
  user_id uuid REFERENCES app_user(id) ON DELETE CASCADE,
  input jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','waiting','done','failed')),
  attempts smallint NOT NULL DEFAULT 0,  -- also the lease token: a runner holding an older attempt cannot write
  lease_until timestamptz,
  spend jsonb NOT NULL DEFAULT '{}',
  reason text CHECK (length(reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_claimable ON job (created_at) WHERE status IN ('queued','running');

-- Checkpoints: a replayed workflow skips steps whose (step, input_sha256) is already stored.
CREATE TABLE job_step (
  job_id uuid NOT NULL REFERENCES job(id) ON DELETE CASCADE,
  step text NOT NULL CHECK (step ~ '^[a-z][a-z0-9_]{0,39}$'),
  input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
  output jsonb NOT NULL,
  model text CHECK (length(model) <= 200),
  tokens_in integer CHECK (tokens_in >= 0),
  tokens_out integer CHECK (tokens_out >= 0),
  yt_units integer CHECK (yt_units >= 0),
  ms integer CHECK (ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, step, input_sha256)
);

-- Nonces seen in the last 5 minutes, so a captured internal request cannot be replayed.
CREATE TABLE internal_nonce (
  nonce text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);
