CREATE TABLE IF NOT EXISTS collection_runs (
 id uuid PRIMARY KEY, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 status text NOT NULL, report jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS collection_articles (
 id text PRIMARY KEY, url text NOT NULL UNIQUE, title text NOT NULL, body text NOT NULL,
 content_hash text NOT NULL, classification text NOT NULL,
 discovered_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS collection_evidence (
 article_id text NOT NULL REFERENCES collection_articles(id), source text NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(article_id,source)
);
CREATE INDEX IF NOT EXISTS collection_evidence_source ON collection_evidence(source);
CREATE TABLE IF NOT EXISTS collection_candidates (
 domain text NOT NULL, url text NOT NULL, query text NOT NULL, status text NOT NULL DEFAULT 'pending',
 discovered_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(url,query)
);
ALTER TABLE collection_candidates ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE collection_candidates ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE collection_candidates ADD COLUMN IF NOT EXISTS note text;
CREATE INDEX IF NOT EXISTS collection_candidates_status ON collection_candidates(status, discovered_at DESC);
CREATE TABLE IF NOT EXISTS collection_sources (
 id text PRIMARY KEY,
 kind text NOT NULL,
 name text NOT NULL,
 url text NOT NULL DEFAULT '',
 enabled boolean NOT NULL DEFAULT true,
 managed_by text NOT NULL DEFAULT 'config',
 interval_minutes integer NOT NULL DEFAULT 1440 CHECK (interval_minutes BETWEEN 1 AND 10080),
 next_run_at timestamptz NOT NULL DEFAULT now(),
 etag text,
 last_modified text,
 list_hash text,
 cursor jsonb NOT NULL DEFAULT '{}',
 config jsonb NOT NULL DEFAULT '{}',
 last_checked_at timestamptz,
 last_success_at timestamptz,
 last_status text,
 last_error text,
 fail_count integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS collection_sources_due ON collection_sources(enabled, next_run_at);
CREATE TABLE IF NOT EXISTS collection_source_runs (
 id uuid PRIMARY KEY,
 source_id text NOT NULL REFERENCES collection_sources(id) ON DELETE CASCADE,
 started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 status text NOT NULL,
 count integer NOT NULL DEFAULT 0,
 report jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS collection_source_runs_source ON collection_source_runs(source_id, started_at DESC);
ALTER TABLE collection_articles ADD COLUMN IF NOT EXISTS published_at timestamptz;
ALTER TABLE collection_articles ADD COLUMN IF NOT EXISTS freshness text;
ALTER TABLE collection_articles ADD COLUMN IF NOT EXISTS dedup_hash text;
ALTER TABLE collection_articles ADD COLUMN IF NOT EXISTS duplicate_of text REFERENCES collection_articles(id);
CREATE INDEX IF NOT EXISTS collection_articles_dedup ON collection_articles(dedup_hash);
CREATE INDEX IF NOT EXISTS collection_articles_duplicate ON collection_articles(duplicate_of);
CREATE INDEX IF NOT EXISTS collection_articles_discovered ON collection_articles(discovered_at DESC);
CREATE TABLE IF NOT EXISTS collection_targets (
 id text PRIMARY KEY, region text NOT NULL DEFAULT '', industry text NOT NULL DEFAULT '',
 keywords jsonb NOT NULL DEFAULT '[]', freshness_days integer NOT NULL DEFAULT 30,
 created_at timestamptz NOT NULL DEFAULT now(), last_run_at timestamptz
);
ALTER TABLE collection_targets ADD COLUMN IF NOT EXISTS freshness_days integer NOT NULL DEFAULT 30;
CREATE TABLE IF NOT EXISTS collection_target_articles (
 target_id text NOT NULL REFERENCES collection_targets(id) ON DELETE CASCADE,
 article_id text NOT NULL REFERENCES collection_articles(id) ON DELETE CASCADE,
 query text NOT NULL, relevance smallint NOT NULL,
 first_seen_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(target_id,article_id)
);
CREATE INDEX IF NOT EXISTS collection_target_articles_recent ON collection_target_articles(target_id,last_seen_at DESC);
