package auriga.collab.app;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.persistence.TenantTransactionManager;
import auriga.common.persistence.UuidV7;
import auriga.contracts.iam.v1.NetworkMailMember;
import java.sql.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.node.ObjectNode;

/** One immutable member-owned message, visible in two folders. No session dispatch. */
public final class NetworkMemberMail {
  private final JdbcTemplate jdbc;
  private final TransactionTemplate tx;

  public NetworkMemberMail(TenantTransactionManager manager) {
    jdbc = new JdbcTemplate(manager.getDataSource());
    tx = new TransactionTemplate(manager);
  }

  public record Letter(
      UUID request,
      UUID recipient,
      String subject,
      String text,
      UUID replyTo,
      boolean agent,
      boolean automatic) {}

  public ObjectNode send(NetworkMailMember actor, NetworkMailMember target, Letter letter) {
    UUID tenant = TenantContext.require();
    UUID sender = UUID.fromString(actor.getMemberId());
    if (sender.equals(letter.recipient())
        || !letter.recipient().toString().equals(target.getMemberId()))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    if (letter.automatic() && (!letter.agent() || letter.replyTo() == null))
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    return tx.execute(
        status -> {
          // Serialize the sender's budget and request IDs across all of their devices.
          jdbc.queryForList(
              "SELECT pg_advisory_xact_lock(hashtextextended(?,0))",
              tenant + "/member-mail/" + sender);
          var existing =
              jdbc.queryForList(
                  """
        SELECT * FROM collab.network_member_mail
        WHERE tenant_id=? AND sender_id=? AND request_id=?
        """,
                  tenant,
                  sender,
                  letter.request());
          if (!existing.isEmpty()) {
            var row = existing.getFirst();
            if (!letter.recipient().equals(row.get("recipient_id"))
                || !letter.subject().equals(row.get("subject"))
                || !letter.text().equals(row.get("body_text"))
                || !Objects.equals(letter.replyTo(), row.get("reply_to"))
                || !Boolean.valueOf(letter.agent()).equals(row.get("via_agent"))
                || !Boolean.valueOf(letter.automatic()).equals(row.get("auto_reply")))
              throw new AurigaException(CommonErrors.CONFLICT);
            return receipt(row);
          }
          if (letter.replyTo() != null) {
            var originals =
                jdbc.queryForList(
                    """
          SELECT via_agent,auto_reply FROM collab.network_member_mail
          WHERE tenant_id=? AND id=? AND recipient_id=? AND sender_id=?
          """,
                    tenant,
                    letter.replyTo(),
                    sender,
                    letter.recipient());
            if (originals.size() != 1) throw new AurigaException(CommonErrors.NOT_FOUND);
            if (letter.automatic()
                && (Boolean.TRUE.equals(originals.getFirst().get("via_agent"))
                    || Boolean.TRUE.equals(originals.getFirst().get("auto_reply"))))
              throw new AurigaException(CommonErrors.FORBIDDEN);
          }
          Integer recent =
              jdbc.queryForObject(
                  """
        SELECT count(*) FROM collab.network_member_mail
        WHERE tenant_id=? AND sender_id=? AND created_at>clock_timestamp()-interval '1 minute'
        """,
                  Integer.class,
                  tenant,
                  sender);
          if (recent == null || recent >= 30) throw new AurigaException(CommonErrors.RATE_LIMITED);
          // Publish incoming messages in commit order across different senders.
          // A poller uses the first visible row as its checkpoint. Use a separate
          // lock namespace from sender budgets, also for reciprocal messages.
          jdbc.queryForList(
              "SELECT pg_advisory_xact_lock(?,hashtext(?))",
              0x4D41494C,
              tenant + "/" + letter.recipient());
          var saved =
              jdbc.queryForList(
                  """
        INSERT INTO collab.network_member_mail(id,tenant_id,sender_id,recipient_id,request_id,sender_name,
          recipient_name,subject,body_text,reply_to,via_agent,auto_reply,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,GREATEST(clock_timestamp(),
            (SELECT max(created_at) + interval '1 microsecond' FROM collab.network_member_mail
             WHERE tenant_id=? AND recipient_id=?))) ON CONFLICT DO NOTHING RETURNING id,created_at
        """,
                  UuidV7.next(),
                  tenant,
                  sender,
                  letter.recipient(),
                  letter.request(),
                  actor.getDisplayName(),
                  target.getDisplayName(),
                  letter.subject(),
                  letter.text(),
                  letter.replyTo(),
                  letter.agent(),
                  letter.automatic(),
                  tenant,
                  letter.recipient());
          if (saved.size() != 1) throw new AurigaException(CommonErrors.CONFLICT);
          return receipt(saved.getFirst());
        });
  }

  private static ObjectNode receipt(Map<String, Object> row) {
    return NetworkJson.object()
        .put("id", row.get("id").toString())
        .put("createdAt", ((Timestamp) row.get("created_at")).toInstant().toString());
  }

  private static final String SUMMARY =
      """
    SELECT m.id,m.sender_id,m.recipient_id,m.sender_name,m.recipient_name,m.subject,m.created_at,m.read_at,
      m.via_agent,m.auto_reply,m.reply_to,
      EXISTS(SELECT 1 FROM collab.network_member_mail a WHERE a.tenant_id=m.tenant_id AND a.reply_to=m.id AND a.auto_reply) AS replied
    """;

  private static ObjectNode summary(ResultSet row, UUID actor, boolean detail) throws SQLException {
    var result =
        NetworkJson.object()
            .put("id", row.getString("id"))
            .put("createdAt", row.getTimestamp("created_at").toInstant().toString())
            .put("senderId", row.getString("sender_id"))
            .put("recipientId", row.getString("recipient_id"))
            .put("senderName", row.getString("sender_name"))
            .put("recipientName", row.getString("recipient_name"))
            .put("subject", row.getString("subject"))
            .put("viaAgent", row.getBoolean("via_agent"))
            .put("autoReply", row.getBoolean("auto_reply"));
    if (actor.equals(row.getObject("recipient_id", UUID.class))) {
      result.put("autoReplied", row.getBoolean("replied"));
      Timestamp read = row.getTimestamp("read_at");
      if (read != null) result.put("readAt", read.toInstant().toString());
    }
    if (row.getString("reply_to") != null) result.put("replyTo", row.getString("reply_to"));
    if (detail) result.put("text", row.getString("body_text"));
    return result;
  }

  public ObjectNode list(UUID actor, boolean inbox, UUID cursor, int limit) {
    UUID tenant = TenantContext.require();
    String field = inbox ? "recipient_id" : "sender_id";
    return tx.execute(
        status -> {
          var args = new ArrayList<Object>(List.of(tenant, actor));
          String after = "";
          if (cursor != null) {
            var values =
                jdbc.queryForList(
                    "SELECT created_at FROM collab.network_member_mail WHERE tenant_id=? AND "
                        + field
                        + "=? AND id=?",
                    Timestamp.class,
                    tenant,
                    actor,
                    cursor);
            if (values.size() != 1) throw new AurigaException(CommonErrors.VALIDATION_FAILED);
            after = " AND (m.created_at,m.id)<(?,?)";
            args.add(values.getFirst());
            args.add(cursor);
          }
          args.add(limit + 1);
          var rows =
              jdbc.query(
                  SUMMARY
                      + " FROM collab.network_member_mail m WHERE m.tenant_id=? AND m."
                      + field
                      + "=?"
                      + after
                      + " ORDER BY m.created_at DESC,m.id DESC LIMIT ?",
                  (row, i) -> summary(row, actor, false),
                  args.toArray());
          var result = NetworkJson.object();
          var items = result.putArray("items");
          rows.stream().limit(limit).forEach(items::add);
          if (rows.size() > limit)
            result.put("nextCursor", rows.get(limit - 1).path("id").asString());
          if (inbox)
            result.put(
                "unreadCount",
                jdbc.queryForObject(
                    "SELECT least(count(*),2147483647) FROM collab.network_member_mail WHERE tenant_id=? AND recipient_id=? AND read_at IS NULL",
                    Integer.class,
                    tenant,
                    actor));
          return result;
        });
  }

  public ObjectNode read(UUID actor, UUID id, boolean mark) {
    var tenant = TenantContext.require();
    return tx.execute(
        status -> {
          if (mark)
            jdbc.update(
                "UPDATE collab.network_member_mail SET read_at=clock_timestamp() WHERE tenant_id=? AND id=? AND recipient_id=? AND read_at IS NULL",
                tenant,
                id,
                actor);
          var rows =
              jdbc.query(
                  SUMMARY
                      + ",m.body_text FROM collab.network_member_mail m WHERE m.tenant_id=? AND m.id=? AND (m.recipient_id=? OR m.sender_id=?)",
                  (row, i) -> summary(row, actor, true),
                  tenant,
                  id,
                  actor,
                  actor);
          if (rows.size() != 1) throw new AurigaException(CommonErrors.NOT_FOUND);
          return rows.getFirst();
        });
  }
}
