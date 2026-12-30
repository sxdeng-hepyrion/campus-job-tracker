-- Parsing stage only. It reads collection_articles from the collection schema and writes its own tables.
CREATE TABLE IF NOT EXISTS recruitment_extraction_jobs (
 id text PRIMARY KEY,
 article_id text NOT NULL REFERENCES collection_articles(id) ON DELETE CASCADE,
 content_hash text NOT NULL,
 extractor_version text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','ready','needs_review','not_recruitment','superseded','failed')),
 error text,
 started_at timestamptz,
 finished_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (article_id, content_hash, extractor_version)
);
-- Job status 'not_recruitment' means the model judged the article is not a recruitment notice.
-- 'superseded' means another extractor version or content hash replaced this job's rows.
-- Rename the earlier 'skipped' job status when upgrading an existing database.
DO $$
BEGIN
  ALTER TABLE recruitment_extraction_jobs DROP CONSTRAINT IF EXISTS recruitment_extraction_jobs_status_check;
  UPDATE recruitment_extraction_jobs SET status='not_recruitment' WHERE status='skipped';
  ALTER TABLE recruitment_extraction_jobs ADD CONSTRAINT recruitment_extraction_jobs_status_check
    CHECK (status IN ('pending','running','ready','needs_review','not_recruitment','superseded','failed'));
END $$;
CREATE TABLE IF NOT EXISTS recruitment_opportunities (
 id text PRIMARY KEY,
 article_id text NOT NULL REFERENCES collection_articles(id) ON DELETE CASCADE,
 content_hash text NOT NULL,
 extractor_version text NOT NULL,
 opportunity_no integer NOT NULL,
 sources text[] NOT NULL DEFAULT '{}',
 article_url text NOT NULL,
 article_title text NOT NULL,
 published_at timestamptz,
 notice_type text,
 company_name text,
 company_type text,
 company_industry text,
 recruitment_start_date date,
 recruitment_start_time time,
 deadline_date date,
 deadline_time time,
 deadline_kind text CHECK (deadline_kind IN ('fixed','rolling','until_filled','long_term','unknown')),
 deadline_text text,
 locations text[] NOT NULL DEFAULT '{}',
 work_mode text,
 position_title text,
 headcount_text text,
 headcount integer CHECK (headcount IS NULL OR headcount >= 0),
 education text,
 majors text[] NOT NULL DEFAULT '{}',
 graduation_years text[] NOT NULL DEFAULT '{}',
 experience text,
 salary_text text,
 application_method text,
 application_url text,
 application_email text,
 requirements text[] NOT NULL DEFAULT '{}',
 evidence text[] NOT NULL DEFAULT '{}',
 extraction_source text NOT NULL DEFAULT 'model' CHECK (extraction_source IN ('rules','model','mixed','manual')),
 confidence numeric(4,3),
 status text NOT NULL DEFAULT 'needs_review' CHECK (status IN ('ready','needs_review')),
 review_reasons text[] NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (article_id, content_hash, extractor_version, opportunity_no)
);
DO $$
BEGIN
  ALTER TABLE recruitment_opportunities ALTER COLUMN extraction_source SET DEFAULT 'model';
END $$;
CREATE INDEX IF NOT EXISTS recruitment_opportunities_status_deadline ON recruitment_opportunities(status, deadline_date);
CREATE INDEX IF NOT EXISTS recruitment_opportunities_company_type ON recruitment_opportunities(company_type);
CREATE INDEX IF NOT EXISTS recruitment_opportunities_industry ON recruitment_opportunities(company_industry);
CREATE INDEX IF NOT EXISTS recruitment_opportunities_sources ON recruitment_opportunities USING GIN(sources);
CREATE INDEX IF NOT EXISTS recruitment_opportunities_locations ON recruitment_opportunities USING GIN(locations);
