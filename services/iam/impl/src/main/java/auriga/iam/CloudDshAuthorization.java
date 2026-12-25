package auriga.iam;

import static auriga.contracts.iam.v1.SessionAudience.*;
import static auriga.contracts.iam.v1.SharedEnterpriseCredentialState.*;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.security.AuthorizationRules;
import auriga.contracts.workspace.v1.*;
import auriga.iam.api.CredentialInstallationScope;
import auriga.iam.api.PermissionResolver;
import auriga.workspace.api.CloudDshGrants;
import java.time.*;
import java.time.format.DateTimeParseException;
import java.util.UUID;
import java.util.function.Supplier;
import tools.jackson.databind.node.ObjectNode;

/** IAM holds the live browser session lock throughout the local Workspace decision. */
public final class CloudDshAuthorization {
  private final IamStore store;
  private final SessionManager sessions;
  private final UacSessions uac;
  private final PermissionResolver permissions;
  private final CredentialInstallationScope installation;
  private final Clock clock;

  CloudDshAuthorization(
      IamStore store,
      SessionManager sessions,
      UacSessions uac,
      PermissionResolver permissions,
      CredentialInstallationScope installation,
      Clock clock) {
    this.store = store;
    this.sessions = sessions;
    this.uac = uac;
    this.permissions = permissions;
    this.installation = installation;
    this.clock = clock;
  }

  <T> T read(CloudActor actor, Supplier<T> operation) {
    requireEdge(actor);
    return store.tx(
        () -> {
          session(actor);
          return operation.get();
        });
  }

  CheckAccessResponse checkedAccess(CheckAccessRequest request, CloudDshGrants grants) {
    if (!request.getIncludeProfile())
      return CheckAccessResponse.newBuilder().setGrant(check(request, grants)).build();
    var actor = request.getActor();
    requireEdge(actor);
    if (actor.getAudience() != SESSION_AUDIENCE_PORTAL || request.getCatalogRevision() != 0)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return store.tx(
        () -> {
          var row = session(actor);
          var grant = grants.check(actor, request.getTarget());
          String accountId = actor.getAccountId();
          if (!grant.getTarget().equals(request.getTarget())
              || !grant.getMemberId().equals(accountId))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          var account = store.get("account", accountId, false);
          if (account == null || !"active".equals(account.path("status").asString()))
            throw new AurigaException(CommonErrors.UNAUTHENTICATED);
          var view = DeviceProfile.project(account, accountId, actor.getTenantId()).path("account");
          var profile =
              CloudDisplayProfile.newBuilder()
                  .setDisplayName(view.path("displayName").asString(""))
                  .setAvatarUrl(view.path("avatarUrl").asString(""));
          // Only the verified UAC provider's subject is an employee number.
          // Never open a task credential or infer it from a team account name.
          if (row.has("uacCredentialId") && row.has("uacSessionBinding")) {
            String provider = row.path("providerId").asString("");
            for (var identity : store.matching("identity", "accountId", accountId)) {
              if (!provider.isBlank()
                  && provider.equals(identity.path("providerId").asString())
                  && accountId.equals(identity.path("accountId").asString())) {
                String subject = identity.path("subject").asString("");
                if (UacTokenVerification.validUser(subject)) profile.setEmployeeId(subject);
                break;
              }
            }
          }
          return CheckAccessResponse.newBuilder().setGrant(grant).setProfile(profile).build();
        });
  }

  private CloudGrant check(CheckAccessRequest request, CloudDshGrants grants) {
    var actor = request.getActor();
    long revision = request.getCatalogRevision();
    if (revision == 0) return read(actor, () -> grants.check(actor, request.getTarget()));
    requireEdge(actor);
    if (actor.getAudience() != SESSION_AUDIENCE_PORTAL || revision < 0)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return sessions.withSigningKey(
        () ->
            store.tx(
                () -> {
                  var row = session(actor);
                  var grant = grants.check(actor, request.getTarget());
                  if (grant.getRevision() != revision
                      || !grant.getTarget().equals(request.getTarget())
                      || !grant.getMemberId().equals(actor.getAccountId()))
                    throw new AurigaException(CommonErrors.NOT_FOUND);
                  sessions.refreshCatalogProjection(row);
                  return grant;
                }));
  }

  CloudGrant set(SetAccessRequest request, CloudDshGrants grants) {
    return write(request.getActor(), request.getMemberId(), () -> grants.set(request));
  }

  CloudGrant setSharing(SetSharingRequest request, CloudDshGrants grants) {
    // Inactive accounts must remain removable. Only additions need an active account.
    return write(request.getActor(), request.getAddMemberId(), () -> grants.setSharing(request));
  }

  RenameAgentResponse rename(RenameAgentRequest request, CloudDshGrants grants) {
    return write(request.getActor(), "", () -> grants.rename(request));
  }

  private <T> T write(CloudActor actor, String member, Supplier<T> operation) {
    requireEdge(actor);
    if (actor.getAudience() != SESSION_AUDIENCE_ADMIN)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return store.tx(
        () -> {
          session(actor);
          if (!member.isEmpty()) {
            requireUuid(member);
            var account = store.get("account", member, false);
            if (account == null
                || !member.equals(account.path("id").asString())
                || !"active".equals(account.path("status").asString()))
              throw new AurigaException(CommonErrors.NOT_FOUND);
          }
          return operation.get();
        });
  }

  TaskIdentityResponse taskIdentity(TaskIdentityRequest request, CloudDshGrants grants) {
    var actor = request.getActor();
    requireEdge(actor);
    if (actor.getAudience() != SESSION_AUDIENCE_PORTAL)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return store.tx(
        () -> {
          var row = session(actor);
          return grants.withGrant(request, () -> identity(row));
        });
  }

  record NetworkGrant(String accountId, Instant expiresAt) {}

  NetworkGrant authorizeNetwork(
      CloudActor actor, CloudTarget target, long revision, CloudDshGrants grants) {
    requireEdge(actor);
    // revision == 0 is valid for unpublished instances maintained by an admin (ADR 0026).
    if (revision < 0) throw new AurigaException(CommonErrors.FORBIDDEN);
    return store.tx(
        () -> {
          var row = session(actor);
          var grant = checkedGrant(actor, target, revision, grants);
          var expiry = sessionExpiry(row);
          // For an exclusive (single-user) instance maintained by an admin, keep the main node
          // anchored to the assigned member account (when active) so admin maintenance never
          // oscillates or overwrites the member's node ownership (ADR 0026 3A).
          String ownerAccountId = actor.getAccountId();
          if (actor.getAudience() == SESSION_AUDIENCE_ADMIN
              && !grant.getMultiUser()
              && !grant.getMemberId().isEmpty()) {
            var assignee = store.get("account", grant.getMemberId(), false);
            if (assignee != null && "active".equals(assignee.path("status").asString()))
              ownerAccountId = grant.getMemberId();
          }
          return new NetworkGrant(ownerAccountId, expiry);
        });
  }

  private Instant sessionExpiry(ObjectNode row) {
    var expiry =
        StandardDevices.minimum(
            instant(row, "expiresAt", CommonErrors.UNAUTHENTICATED),
            instant(row, "idleExpiresAt", CommonErrors.UNAUTHENTICATED));
    if (!clock.instant().isBefore(expiry)) throw new AurigaException(CommonErrors.UNAUTHENTICATED);

    return expiry;
  }

  private CloudGrant checkedGrant(
      CloudActor actor, CloudTarget target, long revision, CloudDshGrants grants) {
    var grant = grants.check(actor, target);
    if (grant.getRevision() != revision
        || !grant.getTarget().equals(target)
        || (actor.getAudience() == SESSION_AUDIENCE_PORTAL
            && !grant.getMemberId().equals(actor.getAccountId())))
      throw new AurigaException(CommonErrors.NOT_FOUND);

    return grant;
  }

  // Match Edge cloudNetworkDevice(agent, "model/"+account+"/"+session). The model
  // namespace is isolated from both the default and member message nodes.
  static String modelDevice(CloudActor actor, CloudTarget target) {
    String name =
        String.join(
            "/",
            "auriga/network/v1",
            actor.getTenantId(),
            target.getInstanceId(),
            target.getDeploymentId(),
            "model",
            actor.getAccountId(),
            actor.getSessionId());
    try {
      var sum =
          java.security.MessageDigest.getInstance("SHA-256")
              .digest(name.getBytes(java.nio.charset.StandardCharsets.UTF_8));
      sum[6] = (byte) ((sum[6] & 15) | 0x80);
      sum[8] = (byte) ((sum[8] & 63) | 0x80);
      var id = java.nio.ByteBuffer.wrap(sum);
      return new UUID(id.getLong(), id.getLong()).toString();
    } catch (java.security.NoSuchAlgorithmException impossible) {
      throw new IllegalStateException(impossible);
    }
  }

  TokenService.IssuedToken issueModelToken(
      IssueCloudModelTokenRequest request,
      CloudDshGrants grants,
      IamNetworkAuthority backing,
      TokenService tokens) {
    var actor = request.getActor();
    requireEdge(actor);
    String device = modelDevice(actor, request.getTarget());
    if (!device.equals(request.getCloudDeviceId()) || request.getRevision() < 0)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return TokenService.withSigningKey(
        tokens,
        () ->
            store.tx(
                () -> {
                  var row = session(actor);
                  checkedGrant(actor, request.getTarget(), request.getRevision(), grants);
                  // Always charge the current operator, including on an assigned main worker.
                  String id = actor.getAccountId();
                  var effective = permissions.resolve(TenantContext.require(), id, "device");
                  if (!effective.contains(DeviceAiResource.INVOKE))
                    throw new AurigaException(CommonErrors.FORBIDDEN);
                  var account = store.get("account", id, false);
                  if (account == null || !"active".equals(account.path("status").asString()))
                    throw new AurigaException(CommonErrors.UNAUTHENTICATED);
                  var now = clock.instant();
                  // AI gateway also bounds the SSE stream by token expiry.
                  var expiry = StandardDevices.minimum(sessionExpiry(row), now.plusSeconds(900));
                  backing.ensureCloudModelDevice(id, device, expiry);
                  var identity =
                      new DeviceAccessAuthority.Identity(actor.getTenantId(), id, device, expiry);
                  var issued =
                      tokens.deviceAi(
                          identity,
                          now,
                          account.path("memberType").asString("member"),
                          effective,
                          null);
                  if (issued == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
                  return issued;
                }));
  }

  private void requireEdge(CloudActor actor) {
    var caller =
        AuthorizationRules.currentPrincipal()
            .orElseThrow(() -> new AurigaException(CommonErrors.UNAUTHENTICATED));
    if (!caller.isInternalService()
        || !"svc:edge".equals(caller.subject())
        || !TenantContext.PLATFORM_TENANT.equals(caller.tenantId())
        || TenantContext.current().filter(installation::permits).isEmpty()
        || TenantContext.PLATFORM_TENANT.equals(TenantContext.require())
        || !TenantContext.require().toString().equals(actor.getTenantId()))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    requireUuid(actor.getAccountId());
    requireUuid(actor.getSessionId());
  }

  private static void requireUuid(String text) {
    try {
      if (UUID.fromString(text).toString().equals(text)) return;
    } catch (IllegalArgumentException invalid) {
      // Use the same error for non-canonical and malformed IDs.
    }
    throw new AurigaException(CommonErrors.VALIDATION_FAILED);
  }

  private ObjectNode session(CloudActor actor) {
    String audience =
        switch (actor.getAudience()) {
          case SESSION_AUDIENCE_ADMIN -> "admin";
          case SESSION_AUDIENCE_PORTAL -> "portal";
          default -> throw new AurigaException(CommonErrors.FORBIDDEN);
        };
    var row = sessions.activeById(actor.getSessionId());
    if (row == null
        || row.has("managedInstance")
        || row.has("kind")
        || !actor.getTenantId().equals(row.path("tenantId").asString())
        || !actor.getSessionId().equals(row.path("id").asString())
        || !actor.getSessionId().equals(row.path("sessionId").asString())
        || !actor.getAccountId().equals(row.path("accountId").asString())
        || !audience.equals(row.path("audience").asString()))
      throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    if (actor.getAudience() == SESSION_AUDIENCE_ADMIN
        && !permissions
            .resolve(TenantContext.require(), actor.getAccountId(), audience)
            .contains("workspace.agents.write")) throw new AurigaException(CommonErrors.FORBIDDEN);
    return row;
  }

  private TaskIdentityResponse identity(ObjectNode row) {
    var expiry =
        StandardDevices.minimum(
            instant(row, "expiresAt", CommonErrors.UNAUTHENTICATED),
            instant(row, "idleExpiresAt", CommonErrors.UNAUTHENTICATED));
    if (!clock.instant().isBefore(expiry)) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    var result =
        TaskIdentityResponse.newBuilder().setExpiresAt(SessionManager.timestamp(expiry.toString()));
    if (!row.has("uacCredentialId")) {
      if (row.has("uacSessionBinding") || row.has("authGeneration"))
        throw new AurigaException(CommonErrors.UNAUTHENTICATED);
      return result.setState(SHARED_ENTERPRISE_CREDENTIAL_STATE_ABSENT).build();
    }
    var binding = row.path("uacSessionBinding");
    if (!binding.isObject()
        || !binding.path("sourceSessionId").equals(row.path("sessionId"))
        || !binding.path("providerId").equals(row.path("providerId"))
        || !binding.path("authGeneration").equals(row.path("authGeneration")))
      throw new AurigaException(CommonErrors.UNAUTHENTICATED);

    ObjectNode material;
    try {
      material =
          uac.sharedCredentials(row.path("accountId").asString(), row.path("sessionId").asString());
    } catch (AurigaException e) {
      if (CommonErrors.UNAUTHENTICATED.equals(e.errorCode()))
        throw new AurigaException(CommonErrors.UNAUTHENTICATED);
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    } catch (RuntimeException e) {
      // Do not propagate a decryption/parser exception (or its contents) to the gRPC logger.
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
    var employee = material.path("empNo");
    var token = material.path("token");
    var version = material.path("credentialVersion");
    if (!employee.isString()
        || !UacTokenVerification.validUser(employee.asString())
        || !token.isString()
        || !UacTokenVerification.validToken(token.asString())
        || !version.isIntegralNumber()
        || version.asLong() <= 0) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    instant(material, "updatedAt", CommonErrors.UNAUTHENTICATED);
    return result
        .setState(SHARED_ENTERPRISE_CREDENTIAL_STATE_AVAILABLE)
        .setEmpNo(employee.asString())
        .setToken(token.asString())
        .setCredentialVersion(version.asLong())
        .setUpdatedAt(material.path("updatedAt").asString())
        .build();
  }

  private static Instant instant(ObjectNode row, String field, ErrorCode error) {
    try {
      return Instant.parse(row.path(field).asString(""));
    } catch (DateTimeParseException invalid) {
      throw new AurigaException(error);
    }
  }
}
