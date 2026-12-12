-- Member mail is passive. It never creates a session, admission, prompt or execution.
CREATE TABLE network_member_mail (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  sender_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  request_id uuid NOT NULL,
  sender_name text NOT NULL,
  recipient_name text NOT NULL,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 160),
  body_text text NOT NULL CHECK (char_length(body_text) BETWEEN 1 AND 8000),
  reply_to uuid,
  via_agent boolean NOT NULL,
  auto_reply boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,sender_id,request_id),
  FOREIGN KEY(tenant_id,reply_to) REFERENCES network_member_mail(tenant_id,id),
  CHECK(sender_id<>recipient_id),
  CHECK(NOT auto_reply OR (via_agent AND reply_to IS NOT NULL))
);
CREATE UNIQUE INDEX network_member_mail_auto ON network_member_mail(tenant_id,reply_to) WHERE auto_reply;
CREATE INDEX network_member_mail_received ON network_member_mail(tenant_id,recipient_id,created_at DESC,id DESC);
CREATE INDEX network_member_mail_sent ON network_member_mail(tenant_id,sender_id,created_at DESC,id DESC);
CREATE INDEX network_member_mail_unread ON network_member_mail(tenant_id,recipient_id) WHERE read_at IS NULL;
SELECT auriga_enable_tenant_rls('network_member_mail');
