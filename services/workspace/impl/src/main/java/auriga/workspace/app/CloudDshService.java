package auriga.workspace.app;

import static auriga.contracts.iam.v1.SessionAudience.*;

import auriga.common.audit.AuditEntry;
import auriga.common.audit.AuditLogger;
import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.persistence.UuidV7;
import auriga.contracts.org.v1.MemberStatus;
import auriga.contracts.org.v1.MemberType;
import auriga.contracts.workspace.v1.*;
import auriga.workspace.api.CloudDshGrants;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.persistence.WorkspaceStore;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.*;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/** Per-installation grants. This authority has no route to provision or modify a DSH. */
public final class CloudDshService implements CloudDshGrants {
  private static final Pattern DEPLOYMENT = Pattern.compile("[0-9a-f]{64}");
  // '*' cannot be a UUID. Its grant revision applies only to members outside the roster.
  private static final String ADMIN =
      """
      SELECT instance_id,deployment_id,COALESCE(revision,0) AS revision,member_id,display_name,name_revision,
             shared_revisions IS NOT NULL AS multi_user,
             (shared_revisions ->> '*') IS NOT NULL AS all_users,
             ARRAY(SELECT jsonb_object_keys(shared_revisions - '*'::text) ORDER BY 1) AS members
        FROM cloud_dsh_grant FULL JOIN cloud_dsh_name USING(tenant_id,instance_id,deployment_id)
       WHERE tenant_id=?
      """;
  // Only project the caller's grant. Never materialize peers on the portal path.
  private static final String PORTAL =
      """
      SELECT instance_id,deployment_id,display_name,0 AS name_revision,
             COALESCE((shared_revisions ->> viewer.account::text)::bigint,
                      (shared_revisions ->> '*')::bigint,revision) AS revision,
             viewer.account AS member_id,shared_revisions IS NOT NULL AS multi_user,
             false AS all_users, ARRAY[]::text[] AS members
        FROM cloud_dsh_grant LEFT JOIN cloud_dsh_name USING(tenant_id,instance_id,deployment_id)
       CROSS JOIN (VALUES (?::uuid,?::boolean)) AS viewer(account,sharing)
       WHERE tenant_id=?
         AND (member_id=viewer.account OR
              (viewer.sharing AND ((shared_revisions ->> viewer.account::text) IS NOT NULL
                                   OR (shared_revisions ->> '*') IS NOT NULL)))
      """;
  private static final String TARGET = " AND instance_id=? AND deployment_id=?";
  private static final String ORDER = " ORDER BY instance_id,deployment_id";
  private final WorkspaceStore store;
  private final WorkspaceInputs org;
  private final AuditLogger audit;

  public CloudDshService(WorkspaceStore store, WorkspaceInputs org, AuditLogger audit) {
    this.store = store;
    this.org = org;
    this.audit = audit;
  }

  @Override
  public List<CloudGrant> list(CloudActor actor) {
    UUID tenant = tenant(actor);
    if (actor.getAudience() == SESSION_AUDIENCE_ADMIN)
      return store.tx(() -> store.jdbc.query(ADMIN + ORDER, CloudDshService::grant, tenant));
    UUID member = member(tenant, actor.getAccountId());
    return store.tx(() -> portal(actor, tenant, member, null));
  }

  private List<CloudGrant> portal(CloudActor actor, UUID tenant, UUID member, CloudTarget target) {
    List<Object> args = new ArrayList<>(List.of(member, actor.getSupportsShared(), tenant));
    if (target != null) {
      args.add(instance(target));
      args.add(target.getDeploymentId());
    }
    return store.jdbc.query(
        PORTAL + (target == null ? ORDER : TARGET), CloudDshService::grant, args.toArray());
  }

  @Override
  public CloudGrant check(CloudActor actor, CloudTarget target) {
    UUID tenant = tenant(actor);
    if (actor.getAudience() == SESSION_AUDIENCE_ADMIN) {
      UUID instance = instance(target);
      return store.tx(() -> current(tenant, instance, target));
    }
    UUID member = member(tenant, actor.getAccountId());
    return store.tx(
        () -> {
          var rows = portal(actor, tenant, member, target);
          if (rows.isEmpty()) throw new AurigaException(CommonErrors.NOT_FOUND);
          return rows.getFirst();
        });
  }

  @Override
  public CloudGrant set(SetAccessRequest request) {
    var actor = request.getActor();
    var target = request.getTarget();
    long expected = request.getExpectedRevision();
    UUID tenant = authorizeEdit(actor, expected);
    UUID instance = instance(target);
    UUID recipient = request.getMemberId().isEmpty() ? null : member(tenant, request.getMemberId());
    return store.tx(
        () -> {
          var before = current(tenant, instance, target);
          if (before.getRevision() != expected || before.getMultiUser())
            throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          // The initial insert and every later update are independently fenced in SQL.
          int written =
              expected == 0
                  ? store.jdbc.update(
                      """
              INSERT INTO cloud_dsh_grant(id,tenant_id,instance_id,deployment_id,member_id,revision)
              VALUES(?,?,?,?,?,1) ON CONFLICT(tenant_id,instance_id,deployment_id) DO NOTHING
              """,
                      UuidV7.next(),
                      tenant,
                      instance,
                      target.getDeploymentId(),
                      recipient)
                  : store.jdbc.update(
                      """
              UPDATE cloud_dsh_grant SET member_id=?,revision=revision+1
              WHERE tenant_id=? AND instance_id=? AND deployment_id=? AND revision=? AND shared_revisions IS NULL
              """,
                      recipient,
                      tenant,
                      instance,
                      target.getDeploymentId(),
                      expected);
          if (written != 1) throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          var grant =
              CloudGrant.newBuilder()
                  .setTarget(target)
                  .setRevision(expected + 1)
                  .setMemberId(request.getMemberId())
                  .build();
          audit.record(
              entry(actor, target, grant.getRevision(), recipient == null ? "revoke" : "assign")
                  .detail("previousMemberId", before.getMemberId())
                  .detail("memberId", grant.getMemberId())
                  .build());
          return grant;
        });
  }

  @Override
  public RenameAgentResponse rename(RenameAgentRequest request) {
    var actor = request.getActor();
    var target = request.getTarget();
    long expected = request.getExpectedNameRevision();
    UUID tenant = authorizeEdit(actor, expected);
    UUID instance = instance(target);
    String name = request.getName();
    if (name.isBlank()
        || !name.equals(name.strip())
        || name.codePointCount(0, name.length()) > 64
        || name.codePoints()
            .anyMatch(
                c ->
                    Character.isISOControl(c)
                        || Character.getType(c) == Character.FORMAT
                        || Character.getType(c) == Character.LINE_SEPARATOR
                        || Character.getType(c) == Character.PARAGRAPH_SEPARATOR))
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    return store.tx(
        () -> {
          int written =
              expected == 0
                  ? store.jdbc.update(
                      """
                      INSERT INTO cloud_dsh_name(id,tenant_id,instance_id,deployment_id,display_name,name_revision)
                      VALUES(?,?,?,?,?,1) ON CONFLICT(tenant_id,instance_id,deployment_id) DO NOTHING
                      """,
                      UuidV7.next(),
                      tenant,
                      instance,
                      target.getDeploymentId(),
                      name)
                  : store.jdbc.update(
                      """
                      UPDATE cloud_dsh_name SET display_name=?,name_revision=name_revision+1
                      WHERE tenant_id=? AND instance_id=? AND deployment_id=? AND name_revision=?
                      """,
                      name,
                      tenant,
                      instance,
                      target.getDeploymentId(),
                      expected);
          if (written != 1) throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          audit.record(
              entry(actor, target, expected + 1, "rename").detail("displayName", name).build());
          return RenameAgentResponse.getDefaultInstance();
        });
  }

  @Override
  public CloudGrant setSharing(SetSharingRequest request) {
    var actor = request.getActor();
    long expected = request.getExpectedRevision();
    UUID tenant = authorizeEdit(actor, expected);
    if (!actor.getSupportsShared()) throw new AurigaException(CommonErrors.FORBIDDEN);
    var target = request.getTarget();
    UUID instance = instance(target);
    String recipient =
        switch (request.getChangeCase()) {
          case ADD_MEMBER_ID -> member(tenant, request.getAddMemberId()).toString();
          case REMOVE_MEMBER_ID -> uuid(request.getRemoveMemberId()).toString();
          case ALL_USERS -> "*";
          case MULTI_USER -> "";
          default -> throw new AurigaException(CommonErrors.VALIDATION_FAILED);
        };
    return store.tx(
        () -> {
          var before = current(tenant, instance, target);
          if (before.getRevision() != expected || !before.getMemberId().isEmpty())
            throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          if (request.hasMultiUser()) {
            if (request.getMultiUser() == before.getMultiUser())
              throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          } else if (request.hasAllUsers()) {
            if (!before.getMultiUser() || request.getAllUsers() == before.getAllUsers())
              throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          } else {
            boolean present = before.getSharedMemberIdsList().contains(recipient);
            if (!before.getMultiUser()
                || before.getAllUsers()
                || (request.hasAddMemberId() ? present : !present))
              throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          }
          int written;
          if (expected == 0) {
            // Validation above permits only enabling an unpublished target here.
            written =
                store.jdbc.update(
                    """
                INSERT INTO cloud_dsh_grant(id,tenant_id,instance_id,deployment_id,shared_revisions,revision)
                VALUES(?,?,?,?,'{}'::jsonb,1) ON CONFLICT(tenant_id,instance_id,deployment_id) DO NOTHING
                """,
                    UuidV7.next(),
                    tenant,
                    instance,
                    target.getDeploymentId());
          } else if (request.hasMultiUser()) {
            written =
                store.jdbc.update(
                    """
                UPDATE cloud_dsh_grant SET revision=revision+1,
                  shared_revisions=CASE WHEN ? THEN '{}'::jsonb ELSE NULL END
                WHERE tenant_id=? AND instance_id=? AND deployment_id=? AND revision=? AND member_id IS NULL
                """,
                    request.getMultiUser(),
                    tenant,
                    instance,
                    target.getDeploymentId(),
                    expected);
          } else {
            written =
                store.jdbc.update(
                    """
                UPDATE cloud_dsh_grant SET revision=revision+1,
                  shared_revisions=CASE WHEN ? THEN shared_revisions || jsonb_build_object(?::text,revision+1)
                                         ELSE shared_revisions - ?::text END
                WHERE tenant_id=? AND instance_id=? AND deployment_id=? AND revision=? AND shared_revisions IS NOT NULL
                """,
                    request.hasAddMemberId() || request.getAllUsers(),
                    recipient,
                    recipient,
                    tenant,
                    instance,
                    target.getDeploymentId(),
                    expected);
          }
          if (written != 1) throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          var after = current(tenant, instance, target);
          String action =
              request.hasMultiUser()
                  ? (after.getMultiUser() ? "enable_sharing" : "disable_sharing")
                  : request.hasAllUsers()
                      ? (request.getAllUsers() ? "share_all" : "roster_only")
                      : (request.hasAddMemberId() ? "share" : "unshare");
          audit.record(
              entry(actor, target, after.getRevision(), action)
                  .detail("memberId", request.hasAllUsers() ? "" : recipient)
                  .detail("allUsers", after.getAllUsers())
                  .detail("memberCount", after.getSharedMemberIdsCount())
                  .build());
          return after;
        });
  }

  @Override
  public <T> T withGrant(TaskIdentityRequest request, Supplier<T> issue) {
    var actor = request.getActor();
    var target = request.getTarget();
    UUID tenant = tenant(actor);
    if (actor.getAudience() != SESSION_AUDIENCE_PORTAL)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    if (request.getRevision() <= 0) throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    UUID instance = instance(target);
    UUID member = member(tenant, actor.getAccountId());
    return store.tx(
        () -> {
          // FOR SHARE conflicts with the UPDATE that changes the member or revision.
          var rows =
              store.jdbc.queryForList(
                  """
          SELECT id FROM cloud_dsh_grant
          WHERE tenant_id=? AND instance_id=? AND deployment_id=?
            AND ((member_id=? AND revision=?) OR (? AND
              COALESCE((shared_revisions ->> ?)::bigint,(shared_revisions ->> '*')::bigint)=?))
          FOR SHARE
          """,
                  UUID.class,
                  tenant,
                  instance,
                  target.getDeploymentId(),
                  member,
                  request.getRevision(),
                  actor.getSupportsShared(),
                  member.toString(),
                  request.getRevision());
          if (rows.isEmpty()) throw new AurigaException(CommonErrors.NOT_FOUND);
          T response = issue.get();
          audit.record(entry(actor, target, request.getRevision(), "task_identity").build());
          return response;
        });
  }

  private static AuditEntry.Builder entry(
      CloudActor actor, CloudTarget target, long revision, String action) {
    return AuditEntry.builder("workspace.cloud_dsh." + action)
        .actor(new AuditEntry.Actor("user", actor.getAccountId()))
        .target("cloud_dsh", target.getInstanceId())
        .detail("deploymentId", target.getDeploymentId())
        .detail("revision", revision);
  }

  private CloudGrant current(UUID tenant, UUID instance, CloudTarget target) {
    var rows =
        store.jdbc.query(
            ADMIN + TARGET, CloudDshService::grant, tenant, instance, target.getDeploymentId());
    return rows.isEmpty() ? CloudGrant.newBuilder().setTarget(target).build() : rows.getFirst();
  }

  private static CloudGrant grant(ResultSet row, int index) throws SQLException {
    var target =
        CloudTarget.newBuilder()
            .setInstanceId(row.getString("instance_id"))
            .setDeploymentId(row.getString("deployment_id"));
    return CloudGrant.newBuilder()
        .setTarget(target)
        .setRevision(row.getLong("revision"))
        .setDisplayName(Objects.toString(row.getString("display_name"), ""))
        .setNameRevision(row.getLong("name_revision"))
        .setMemberId(Objects.toString(row.getString("member_id"), ""))
        .setMultiUser(row.getBoolean("multi_user"))
        .setAllUsers(row.getBoolean("all_users"))
        .addAllSharedMemberIds(Arrays.asList((String[]) row.getArray("members").getArray()))
        .build();
  }

  private static UUID authorizeEdit(CloudActor actor, long expected) {
    UUID tenant = tenant(actor);
    if (actor.getAudience() != SESSION_AUDIENCE_ADMIN)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    if (expected < 0 || expected >= 9007199254740991L)
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    return tenant;
  }

  private static UUID tenant(CloudActor actor) {
    return TenantContext.current()
        .filter(
            t ->
                !TenantContext.PLATFORM_TENANT.equals(t)
                    && t.toString().equals(actor.getTenantId())
                    && (actor.getAudience() == SESSION_AUDIENCE_ADMIN
                        || actor.getAudience() == SESSION_AUDIENCE_PORTAL))
        .orElseThrow(() -> new AurigaException(CommonErrors.FORBIDDEN));
  }

  private UUID member(UUID tenant, String accountId) {
    UUID id = uuid(accountId);
    auriga.contracts.org.v1.Member member;
    try {
      member = org.member(tenant, id);
    } catch (AurigaException e) {
      if (e.errorCode().httpStatus() == 404) throw new AurigaException(CommonErrors.NOT_FOUND);
      throw e;
    }
    if (member == null
        || !tenant.toString().equals(member.getTenantId())
        || !accountId.equals(member.getAccountId())
        || member.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
        || (member.getMemberType() != MemberType.MEMBER_TYPE_MEMBER
            && member.getMemberType() != MemberType.MEMBER_TYPE_EXTERNAL))
      throw new AurigaException(CommonErrors.NOT_FOUND);
    return id;
  }

  private static UUID instance(CloudTarget target) {
    if (!DEPLOYMENT.matcher(target.getDeploymentId()).matches())
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    return uuid(target.getInstanceId());
  }

  private static UUID uuid(String text) {
    try {
      UUID parsed = UUID.fromString(text);
      if (parsed.toString().equals(text)) return parsed;
    } catch (IllegalArgumentException invalid) {
      // Non-canonical IDs also fail validation.
    }
    throw new AurigaException(CommonErrors.VALIDATION_FAILED);
  }
}
