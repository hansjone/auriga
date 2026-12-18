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
  private static final String SELECT =
      "SELECT instance_id,deployment_id,revision,member_id FROM cloud_dsh_grant WHERE tenant_id=?";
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
      return store.tx(() -> store.jdbc.query(SELECT + ORDER, CloudDshService::grant, tenant));
    UUID member = member(tenant, actor.getAccountId());
    return store.tx(
        () ->
            store.jdbc.query(
                SELECT + " AND member_id=?" + ORDER, CloudDshService::grant, tenant, member));
  }

  @Override
  public CloudGrant check(CloudActor actor, CloudTarget target) {
    UUID tenant = tenant(actor);
    UUID instance = instance(target);
    boolean admin = actor.getAudience() == SESSION_AUDIENCE_ADMIN;
    if (!admin) member(tenant, actor.getAccountId());
    return store.tx(
        () -> {
          var grant = current(tenant, instance, target);
          if (!admin && !actor.getAccountId().equals(grant.getMemberId()))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          return grant;
        });
  }

  @Override
  public CloudGrant set(SetAccessRequest request) {
    var actor = request.getActor();
    var target = request.getTarget();
    UUID tenant = tenant(actor);
    if (actor.getAudience() != SESSION_AUDIENCE_ADMIN)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    UUID instance = instance(target);
    long expected = request.getExpectedRevision();
    if (expected < 0 || expected >= 9007199254740991L)
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    UUID recipient = request.getMemberId().isEmpty() ? null : member(tenant, request.getMemberId());
    return store.tx(
        () -> {
          var before = current(tenant, instance, target);
          if (before.getRevision() != expected)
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
              WHERE tenant_id=? AND instance_id=? AND deployment_id=? AND revision=?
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
          WHERE tenant_id=? AND instance_id=? AND deployment_id=? AND member_id=? AND revision=?
          FOR SHARE
          """,
                  UUID.class,
                  tenant,
                  instance,
                  target.getDeploymentId(),
                  member,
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
            SELECT + TARGET, CloudDshService::grant, tenant, instance, target.getDeploymentId());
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
        .setMemberId(Objects.toString(row.getString("member_id"), ""))
        .build();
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
