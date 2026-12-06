-- Module expansion. Backward compatible: existing apps get published version 1, existing records point at it.

-- User module: deactivation + invitations
ALTER TABLE memberships ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','deactivated'));
ALTER TABLE memberships ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email text NOT NULL,
  roles text[] NOT NULL DEFAULT '{}',
  token_hash text NOT NULL UNIQUE,
  invited_by uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE policies ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- Forms + workflow + templates are versioned together as an app version
CREATE TABLE app_versions (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  version int NOT NULL,
  config jsonb NOT NULL,
  published_by uuid REFERENCES users(id),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, version)
);
ALTER TABLE apps ADD COLUMN published_version int;
INSERT INTO app_versions (tenant_id, app_id, version, config) SELECT tenant_id, id, 1, config FROM apps;
UPDATE apps SET published_version = 1;

ALTER TABLE records ADD COLUMN form_version int;
UPDATE records SET form_version = 1;
ALTER TABLE records ALTER COLUMN form_version SET NOT NULL;
ALTER TABLE records ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX records_idempotency ON records (tenant_id, app_id, created_by, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Workflow history: actor, timestamp, outcome of every transition
CREATE TABLE workflow_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  record_id uuid NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id),
  transition text NOT NULL,
  from_state text,
  to_state text NOT NULL,
  form_version int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO workflow_events (tenant_id, record_id, actor_id, transition, from_state, to_state, form_version, created_at)
  SELECT tenant_id, id, created_by, 'create', NULL, state, form_version, created_at FROM records;

-- Communication: one row per (event, recipient, channel); dedup_key makes retries idempotent
CREATE TABLE deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  record_id uuid REFERENCES records(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('inbox','email')),
  dedup_key text NOT NULL,
  template_version int NOT NULL,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','failed')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, dedup_key, channel)
);
ALTER TABLE notifications ADD COLUMN dedup_key text;
CREATE UNIQUE INDEX notifications_dedup ON notifications (tenant_id, dedup_key) WHERE dedup_key IS NOT NULL;
-- Test transport "mailbox": what an email provider would have received (synthetic recipients only)
CREATE TABLE email_outbox (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Reporting: asynchronous exports with retention
CREATE TABLE exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id),
  filters jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','failed','expired')),
  access_fingerprint text,
  content text,
  row_count int,
  error text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE jobs ADD COLUMN locked_at timestamptz;
ALTER TABLE jobs ADD COLUMN dedup_key text;
CREATE UNIQUE INDEX jobs_dedup ON jobs (dedup_key) WHERE dedup_key IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invitations','app_versions','workflow_events','deliveries','email_outbox','exports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Invitation acceptance happens before the invitee is a member, so look up by token hash via a narrow definer function.
CREATE FUNCTION invitation_by_token(p_hash text)
RETURNS TABLE (id uuid, tenant_id uuid, email text, roles text[], expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$ SELECT id, tenant_id, email, roles, expires_at, accepted_at, revoked_at FROM invitations WHERE token_hash = p_hash $$;
-- Lists the tenants a user actively belongs to (for the workspace picker) without exposing other rows.
CREATE FUNCTION tenants_for_user(p_user uuid)
RETURNS TABLE (slug text, name text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$ SELECT t.slug, t.name FROM tenants t JOIN memberships m ON m.tenant_id = t.id WHERE m.user_id = p_user AND m.status = 'active' ORDER BY t.name $$;

-- Retention: generated export files are deleted after expires_at (called by the worker across tenants).
CREATE FUNCTION expire_exports() RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$ WITH x AS (UPDATE exports SET status='expired', content=NULL WHERE status='ready' AND expires_at < now() RETURNING 1) SELECT count(*)::int FROM x $$;
