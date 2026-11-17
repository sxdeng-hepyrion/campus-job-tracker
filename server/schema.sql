CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY, email text NOT NULL UNIQUE, password_hash text NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY, source_system text NOT NULL, source_id text NOT NULL,
  data jsonb NOT NULL, imported_at timestamptz NOT NULL,
  UNIQUE (source_system, source_id)
);
CREATE TABLE IF NOT EXISTS applications (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  job_id uuid REFERENCES jobs, company text NOT NULL, title text NOT NULL, source_url text, note text,
  applied_on date NOT NULL, stage text NOT NULL, version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, UNIQUE(user_id, job_id)
);
CREATE TABLE IF NOT EXISTS application_events (
  id uuid PRIMARY KEY, application_id uuid NOT NULL REFERENCES applications ON DELETE CASCADE,
  kind text NOT NULL, from_stage text, to_stage text NOT NULL, occurred_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS care_preferences (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'enabled', last_delivery timestamptz
);
CREATE TABLE IF NOT EXISTS care_deliveries (
  id uuid PRIMARY KEY, application_id uuid NOT NULL REFERENCES applications ON DELETE CASCADE,
  dedupe_key text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS idempotency (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  operation text NOT NULL, key text NOT NULL, fingerprint text NOT NULL,
  application_id uuid REFERENCES applications ON DELETE SET NULL,
  response jsonb NOT NULL, status integer NOT NULL, expires_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, operation, key)
);
CREATE INDEX IF NOT EXISTS applications_user_updated ON applications(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS application_events_application ON application_events(application_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS application_timeline_entries (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications ON DELETE CASCADE,
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('status', 'action')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS timeline_entries_application ON application_timeline_entries(application_id, day);

ALTER TABLE applications ADD COLUMN IF NOT EXISTS stage_on date;
UPDATE applications a SET stage_on = CASE WHEN stage='applied' THEN applied_on
  ELSE (COALESCE((SELECT occurred_at FROM application_events e WHERE e.application_id=a.id AND e.to_stage=a.stage
    ORDER BY occurred_at DESC,id DESC LIMIT 1), a.created_at) AT TIME ZONE 'Asia/Shanghai')::date END WHERE stage_on IS NULL;
ALTER TABLE applications ALTER COLUMN stage_on SET NOT NULL;
ALTER TABLE application_events ADD COLUMN IF NOT EXISTS effective_on date;
UPDATE application_events SET effective_on=(occurred_at AT TIME ZONE 'Asia/Shanghai')::date WHERE effective_on IS NULL;

ALTER TABLE applications ADD COLUMN IF NOT EXISTS stage_round integer
  CHECK (stage_round IS NULL OR (stage_round > 0 AND stage IN ('assessment', 'interview')));
ALTER TABLE application_events ADD COLUMN IF NOT EXISTS stage_round integer
  CHECK (stage_round IS NULL OR (stage_round > 0 AND to_stage IN ('assessment', 'interview')));

CREATE SEQUENCE IF NOT EXISTS application_event_sequence;
ALTER TABLE application_events ADD COLUMN IF NOT EXISTS sequence bigint;
WITH ordered AS (
  SELECT id, row_number() OVER (ORDER BY occurred_at,id) AS n
  FROM application_events WHERE sequence IS NULL
), base AS (SELECT COALESCE(MAX(sequence),0) AS n FROM application_events)
UPDATE application_events e SET sequence=ordered.n+base.n
FROM ordered,base WHERE e.id=ordered.id;
SELECT setval('application_event_sequence', GREATEST(COALESCE(MAX(sequence),0),1),
  COALESCE(MAX(sequence),0)>0) FROM application_events;
ALTER TABLE application_events ALTER COLUMN sequence SET DEFAULT nextval('application_event_sequence');
ALTER TABLE application_events ALTER COLUMN sequence SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS application_events_sequence ON application_events(sequence);

-- Upgrade the original single-event model once. Later user corrections of the
-- creation event remain valid and must not be rewritten by repeated migrations.
CREATE TABLE IF NOT EXISTS schema_migrations (
  name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name='separate-legacy-applied-origin') THEN
    WITH legacy AS (
      SELECT e.id, e.application_id, a.applied_on, a.created_at,
        row_number() OVER (ORDER BY e.occurred_at,e.id) AS n
      FROM application_events e JOIN applications a ON a.id=e.application_id
      WHERE e.kind='created' AND (e.to_stage<>'applied' OR e.effective_on<>a.applied_on)
    ), base AS (
      SELECT LEAST(COALESCE(MIN(sequence),0),0) AS n FROM application_events
    ), converted AS (
      UPDATE application_events e SET kind='stage_changed'
      FROM legacy WHERE e.id=legacy.id RETURNING e.id
    )
    INSERT INTO application_events
      (id,application_id,kind,from_stage,to_stage,occurred_at,effective_on,stage_round,sequence)
    SELECT gen_random_uuid(),legacy.application_id,'created',NULL,'applied',
      legacy.created_at,legacy.applied_on,NULL,base.n-legacy.n
    FROM legacy CROSS JOIN base JOIN converted ON converted.id=legacy.id;

    WITH ordered AS (
      SELECT id, lag(to_stage) OVER (PARTITION BY application_id ORDER BY effective_on,sequence) AS previous
      FROM application_events
    )
    UPDATE application_events e SET from_stage=ordered.previous FROM ordered WHERE e.id=ordered.id;
    INSERT INTO schema_migrations(name) VALUES ('separate-legacy-applied-origin');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name='chronological-current-state') THEN
    WITH latest AS (
      SELECT DISTINCT ON (application_id) application_id,to_stage,effective_on,stage_round
      FROM application_events ORDER BY application_id,effective_on DESC,sequence DESC
    )
    UPDATE applications a SET stage=latest.to_stage,stage_on=latest.effective_on,
      stage_round=latest.stage_round,version=a.version+1
    FROM latest WHERE a.id=latest.application_id
      AND (a.stage,a.stage_on,a.stage_round) IS DISTINCT FROM (latest.to_stage,latest.effective_on,latest.stage_round);
    INSERT INTO schema_migrations(name) VALUES ('chronological-current-state');
  END IF;
END $$;
