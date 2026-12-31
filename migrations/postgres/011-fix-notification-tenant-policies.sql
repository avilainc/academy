BEGIN;

DROP POLICY IF EXISTS notifications_tenant_isolation ON academy.notifications;
DROP POLICY IF EXISTS notification_preferences_tenant_isolation ON academy.notification_preferences;
DROP POLICY IF EXISTS newsletter_campaigns_tenant_isolation ON academy.newsletter_campaigns;
DROP POLICY IF EXISTS newsletter_suppressions_tenant_isolation ON academy.newsletter_suppressions;

CREATE POLICY notifications_tenant_isolation ON academy.notifications
  USING (tenant = current_setting('academy.tenant', true))
  WITH CHECK (tenant = current_setting('academy.tenant', true));
CREATE POLICY notification_preferences_tenant_isolation ON academy.notification_preferences
  USING (tenant = current_setting('academy.tenant', true))
  WITH CHECK (tenant = current_setting('academy.tenant', true));
CREATE POLICY newsletter_campaigns_tenant_isolation ON academy.newsletter_campaigns
  USING (tenant = current_setting('academy.tenant', true))
  WITH CHECK (tenant = current_setting('academy.tenant', true));
CREATE POLICY newsletter_suppressions_tenant_isolation ON academy.newsletter_suppressions
  USING (tenant = current_setting('academy.tenant', true))
  WITH CHECK (tenant = current_setting('academy.tenant', true));

INSERT INTO academy.schema_migrations(version) VALUES(12) ON CONFLICT DO NOTHING;
COMMIT;
