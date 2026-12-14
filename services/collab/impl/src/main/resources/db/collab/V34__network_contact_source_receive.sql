-- Existing handshakes lack proof of the sender's consent. Keep them on the grant path.
ALTER TABLE collab.network_contact
  ADD COLUMN source_receive_policy_version bigint;

ALTER TABLE collab.network_contact
  ADD CONSTRAINT network_contact_source_receive_pair
    CHECK (source_receive_policy_version IS NULL OR
           (source_receive_policy_version > 0 AND receive_policy_version IS NOT NULL));
