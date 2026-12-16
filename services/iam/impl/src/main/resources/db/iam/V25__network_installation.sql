-- Only the live owner of a node may serve traffic. Previous devices remain
-- evidence for immutable source/connection receipts, never valid endpoints.
ALTER TABLE iam.network_node ADD COLUMN installation_key text;
CREATE UNIQUE INDEX network_live_installation
  ON iam.network_node (tenant_id,account_id,installation_key)
  WHERE NOT revoked AND installation_key IS NOT NULL;

CREATE TABLE iam.network_previous_device (
  tenant_id uuid NOT NULL,
  device_id uuid NOT NULL,
  node numeric(20,0) NOT NULL,
  PRIMARY KEY (tenant_id,device_id),
  FOREIGN KEY (tenant_id,device_id) REFERENCES iam.device(tenant_id,id),
  FOREIGN KEY (tenant_id,node) REFERENCES iam.network_node(tenant_id,node)
);
SELECT iam.auriga_enable_tenant_rls('iam.network_previous_device');
