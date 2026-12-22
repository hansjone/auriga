-- auriga:destructive
-- Cloud DSH uses a private, expiring backing session for its device. It
-- cannot carry a browser cookie, login credential, or a managed lineage.
ALTER TABLE iam.session DROP CONSTRAINT session_provider_or_managed,
  ADD CONSTRAINT session_provider_or_managed CHECK (
    CASE WHEN data->>'kind' = 'cloud_dsh' THEN COALESCE((
      provider_id IS NULL AND data->>'audience' = 'portal'
      AND data->>'sessionId' = id::text AND data->>'tenantId' = tenant_id::text
      AND expires_at IS NOT NULL AND data ? 'expiresAt' AND data ? 'idleExpiresAt'
      AND NOT (data ?| ARRAY['providerId','accessToken','cookieHash','csrfHash','adminCsrfTokens',
                             'managedInstance','managedVersion','uacCredentialId','uacSessionBinding'])
    ), false)
    ELSE provider_id IS NOT NULL OR COALESCE((
      data->>'kind'='managed_device' AND data->>'audience'='portal' AND data ? 'managedInstance' AND data ? 'managedVersion'
      AND NOT data ? 'accessToken' AND NOT data ? 'csrfHash'
    ),false) END
  );
