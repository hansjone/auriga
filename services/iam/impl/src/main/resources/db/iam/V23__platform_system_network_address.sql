-- The role owns this node for its lifetime. Native sessions and NodeControl leases
-- may change independently. System addresses come from the same allocator as devices.
CREATE TABLE iam.platform_system_network_address (
  tenant_id uuid NOT NULL REFERENCES iam.network_realm(tenant_id),
  agent_id uuid NOT NULL,
  node numeric(20,0) NOT NULL CHECK (node BETWEEN 1 AND 18446744073709551615),
  PRIMARY KEY (tenant_id, agent_id),
  UNIQUE (tenant_id, node),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES iam.platform_system_agent(tenant_id,id)
);
SELECT iam.auriga_enable_tenant_rls('iam.platform_system_network_address');
