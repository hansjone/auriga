-- Include successful logins already recorded before the upgrade.
CREATE INDEX session_department_pending ON iam.session (tenant_id, created_at DESC, id)
  WHERE data->'uacLoginInfo'->>'status'='available'
    AND data->>'departmentProjected' IS NULL;
