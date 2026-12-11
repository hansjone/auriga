ALTER TABLE collab.network_node
  ADD COLUMN receive_policy_enabled boolean,
  ADD COLUMN receive_preference_revision varchar(128),
  ADD COLUMN receive_policy_version bigint NOT NULL DEFAULT 1
    CHECK (receive_policy_version > 0);

ALTER TABLE collab.network_recipient
  ADD COLUMN receive_policy_version bigint
    CHECK (receive_policy_version > 0);

ALTER TABLE collab.network_contact
  ADD COLUMN receive_policy_version bigint
    CHECK (receive_policy_version > 0);
