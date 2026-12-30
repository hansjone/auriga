-- Include successful logins already recorded before the upgrade.
CREATE INDEX session_department_pending ON iam.session (tenant_id, created_at DESC, id)
  WHERE data->'uacLoginInfo'->>'status'='available'
    AND data->>'departmentProjected' IS NULL;
CREATE INDEX session_department_generation ON iam.session
  (tenant_id, provider_id, account_id, ((data->>'authGeneration')::bigint))
  WHERE data->'uacLoginInfo'->>'status'='available'
    AND data->'uacLoginInfo'->>'purpose'='login_info';
