BEGIN;
CREATE TABLE IF NOT EXISTS academy.cohorts (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id),
  course_id uuid NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
  starts_at timestamptz NOT NULL, ends_at timestamptz,
  status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','live','finished','cancelled')),
  UNIQUE(tenant,id), FOREIGN KEY(tenant,course_id) REFERENCES academy.courses(tenant,id),
  CHECK(ends_at IS NULL OR ends_at >= starts_at)
);
CREATE TABLE IF NOT EXISTS academy.cohort_members (
  tenant text NOT NULL, cohort_id uuid NOT NULL, subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 255),
  active boolean NOT NULL DEFAULT true, PRIMARY KEY(tenant,cohort_id,subject),
  FOREIGN KEY(tenant,cohort_id) REFERENCES academy.cohorts(tenant,id)
);
CREATE TABLE IF NOT EXISTS academy.live_sessions (
  id uuid PRIMARY KEY, tenant text NOT NULL, cohort_id uuid NOT NULL,
  starts_at timestamptz NOT NULL, ends_at timestamptz, status text NOT NULL DEFAULT 'scheduled'
    CHECK(status IN ('scheduled','live','finished','cancelled')),
  recording_id uuid, UNIQUE(tenant,id),
  FOREIGN KEY(tenant,cohort_id) REFERENCES academy.cohorts(tenant,id),
  FOREIGN KEY(tenant,recording_id) REFERENCES academy.recordings(tenant,id),
  CHECK(ends_at IS NULL OR ends_at >= starts_at)
);
CREATE TABLE IF NOT EXISTS academy.attendance (
  tenant text NOT NULL, session_id uuid NOT NULL, subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 255),
  present boolean NOT NULL DEFAULT false, joined_at timestamptz, left_at timestamptz,
  PRIMARY KEY(tenant,session_id,subject), FOREIGN KEY(tenant,session_id) REFERENCES academy.live_sessions(tenant,id),
  CHECK(left_at IS NULL OR joined_at IS NULL OR left_at >= joined_at)
);
CREATE TABLE IF NOT EXISTS academy.feedback (
  id uuid PRIMARY KEY, tenant text NOT NULL, session_id uuid NOT NULL,
  subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 255), rating integer NOT NULL CHECK(rating BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '' CHECK(length(comment)<=5000), created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant,session_id,subject), FOREIGN KEY(tenant,session_id) REFERENCES academy.live_sessions(tenant,id)
);
CREATE TABLE IF NOT EXISTS academy.activities (
  id uuid PRIMARY KEY, tenant text NOT NULL, cohort_id uuid NOT NULL,
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160), instructions text NOT NULL DEFAULT '', due_at timestamptz,
  UNIQUE(tenant,id), FOREIGN KEY(tenant,cohort_id) REFERENCES academy.cohorts(tenant,id)
);
CREATE TABLE IF NOT EXISTS academy.activity_submissions (
  tenant text NOT NULL, activity_id uuid NOT NULL, subject text NOT NULL,
  answer text NOT NULL CHECK(length(answer)<=50000), submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant,activity_id,subject), FOREIGN KEY(tenant,activity_id) REFERENCES academy.activities(tenant,id)
);
CREATE TABLE IF NOT EXISTS academy.tenant_limits (
  tenant text PRIMARY KEY REFERENCES academy.academies(id), storage_bytes bigint NOT NULL DEFAULT 10737418240 CHECK(storage_bytes>=0),
  video_minutes integer NOT NULL DEFAULT 10000 CHECK(video_minutes>=0), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.usage_daily (
  tenant text NOT NULL REFERENCES academy.academies(id), day date NOT NULL,
  storage_bytes bigint NOT NULL DEFAULT 0 CHECK(storage_bytes>=0), video_minutes integer NOT NULL DEFAULT 0 CHECK(video_minutes>=0),
  PRIMARY KEY(tenant,day)
);
CREATE TABLE IF NOT EXISTS academy.payment_events (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), provider text NOT NULL,
  external_id text NOT NULL, event_type text NOT NULL, status text NOT NULL DEFAULT 'received'
    CHECK(status IN ('received','processed','ignored','failed')), payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(provider,external_id)
);
CREATE TABLE IF NOT EXISTS academy.billing_settings (
  tenant text PRIMARY KEY REFERENCES academy.academies(id),
  pix_minutes integer NOT NULL DEFAULT 60 CHECK(pix_minutes>=0),
  card_minutes integer NOT NULL DEFAULT 30 CHECK(card_minutes>=0),
  boleto_days integer NOT NULL DEFAULT 3 CHECK(boleto_days>=0),
  support_phone text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.affiliates (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), name text NOT NULL, email text NOT NULL,
  commission_bps integer NOT NULL DEFAULT 0 CHECK(commission_bps BETWEEN 0 AND 10000), status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.leads (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), name text NOT NULL, email text NOT NULL,
  phone text NOT NULL DEFAULT '', product text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'new', notes text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.contracts (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), customer text NOT NULL, title text NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK(amount_cents>=0), status text NOT NULL DEFAULT 'pending', starts_at timestamptz, ends_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.subscriptions (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), customer text NOT NULL, title text NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK(amount_cents>=0), interval text NOT NULL DEFAULT 'month', status text NOT NULL DEFAULT 'active', next_charge date, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.refund_requests (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), customer text NOT NULL, reference text NOT NULL,
  reason text NOT NULL, amount_cents bigint NOT NULL DEFAULT 0 CHECK(amount_cents>=0), status text NOT NULL DEFAULT 'requested', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.tracks (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), title text NOT NULL,
  description text NOT NULL DEFAULT '', published boolean NOT NULL DEFAULT false, created bigint NOT NULL, UNIQUE(tenant,id)
);
CREATE TABLE IF NOT EXISTS academy.track_courses (
  tenant text NOT NULL, track_id uuid NOT NULL, course_id uuid NOT NULL, position integer NOT NULL DEFAULT 0,
  PRIMARY KEY(tenant,track_id,course_id), FOREIGN KEY(tenant,track_id) REFERENCES academy.tracks(tenant,id),
  FOREIGN KEY(tenant,course_id) REFERENCES academy.courses(tenant,id)
);
CREATE INDEX IF NOT EXISTS live_sessions_cohort_time ON academy.live_sessions(tenant,cohort_id,starts_at);
CREATE INDEX IF NOT EXISTS attendance_subject ON academy.attendance(tenant,subject);
CREATE INDEX IF NOT EXISTS payment_events_tenant_time ON academy.payment_events(tenant,created_at);
-- Mantém o contrato de status igual ao adapter HTTP e ao piloto SQLite.
ALTER TABLE academy.cohorts DROP CONSTRAINT IF EXISTS cohorts_status_check;
ALTER TABLE academy.cohorts ADD CONSTRAINT cohorts_status_check CHECK(status IN ('scheduled','live','finished','cancelled'));
ALTER TABLE academy.live_sessions DROP CONSTRAINT IF EXISTS live_sessions_status_check;
ALTER TABLE academy.live_sessions ADD CONSTRAINT live_sessions_status_check CHECK(status IN ('scheduled','live','finished','cancelled'));
DO $policies$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['cohorts','cohort_members','live_sessions','attendance','feedback','activities','activity_submissions','tenant_limits','usage_daily','payment_events','billing_settings','affiliates','leads','contracts','subscriptions','refund_requests','tracks','track_courses']
  LOOP
    EXECUTE format('ALTER TABLE academy.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE academy.%I FORCE ROW LEVEL SECURITY',table_name);
    IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='academy' AND tablename=table_name AND policyname='tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON academy.%I USING (tenant = current_setting(''academy.tenant'',true)) WITH CHECK (tenant = current_setting(''academy.tenant'',true))', table_name);
    END IF;
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON academy.%I TO academy_app',table_name);
  END LOOP;
END
$policies$;
INSERT INTO academy.schema_migrations(version) VALUES(2) ON CONFLICT DO NOTHING;
COMMIT;
