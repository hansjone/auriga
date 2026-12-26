-- Admin usage spans all subjects, including revoked keys.
CREATE INDEX budget_usage_tenant_page ON ai.budget_usage(tenant_id,recorded_at,request_id,subject);
