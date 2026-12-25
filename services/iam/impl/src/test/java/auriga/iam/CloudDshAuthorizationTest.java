package auriga.iam;

import static auriga.contracts.iam.v1.SessionAudience.*;
import static auriga.contracts.iam.v1.SharedEnterpriseCredentialState.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import auriga.common.context.*;
import auriga.common.error.*;
import auriga.common.grpc.*;
import auriga.common.security.*;
import auriga.contracts.workspace.v1.*;
import auriga.iam.api.*;
import auriga.workspace.api.CloudDshGrants;
import io.grpc.stub.StreamObserver;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;
import org.junit.jupiter.api.*;
import tools.jackson.databind.node.ObjectNode;

class CloudDshAuthorizationTest {
  private final Instant now = Instant.parse("2026-11-15T00:00:00Z");
  private final Clock clock = Clock.fixed(now, ZoneOffset.UTC);
  private final UUID tenant = UUID.randomUUID();
  private final String account = id(), sid = id(), provider = id(), recipient = id();
  private final CloudActor portal =
      CloudActor.newBuilder()
          .setTenantId(tenant.toString())
          .setAccountId(account)
          .setSessionId(sid)
          .setAudience(SESSION_AUDIENCE_PORTAL)
          .build();
  private final CloudActor admin = portal.toBuilder().setAudience(SESSION_AUDIENCE_ADMIN).build();
  private final CloudTarget target =
      CloudTarget.newBuilder().setInstanceId(id()).setDeploymentId("a".repeat(64)).build();
  private final TaskIdentityRequest task =
      TaskIdentityRequest.newBuilder().setActor(portal).setTarget(target).setRevision(1).build();
  private final SetAccessRequest set =
      SetAccessRequest.newBuilder()
          .setActor(admin)
          .setTarget(target)
          .setMemberId(recipient)
          .build();
  private final ObjectNode session =
      Json.object(
          "id",
          sid,
          "sessionId",
          sid,
          "accountId",
          account,
          "providerId",
          provider,
          "tenantId",
          tenant.toString(),
          "audience",
          "portal",
          "expiresAt",
          now.plusSeconds(1200).toString(),
          "idleExpiresAt",
          now.plusSeconds(300).toString(),
          "revoked",
          false,
          "accessToken",
          Secrets.random(),
          "cookieHash",
          Secrets.random());
  private final ObjectNode user = Json.object("id", account, "status", "active");
  private final IamStore store = mock(IamStore.class);
  private final SessionManager sessions =
      new SessionManager(store, mock(SessionKv.class), null, clock, null, null);
  private final UacCredentialCipher cipher = mock(UacCredentialCipher.class);
  private final UacSessions uac = new UacSessions(store, cipher, null, null, sessions, clock, null);
  private final PermissionResolver permissions = mock(PermissionResolver.class);
  private final CloudDshGrants grants = mock(CloudDshGrants.class);
  private final CloudDshAuthorization auth =
      new CloudDshAuthorization(
          store, sessions, uac, permissions, new CredentialInstallationScope(tenant), clock);
  private final IamGrpcCloudDsh grpc = new IamGrpcCloudDsh(auth, grants);
  private final AurigaPrincipal edge =
      caller("svc:edge", TenantContext.PLATFORM_TENANT, PrincipalType.INTERNAL_SERVICE);

  @BeforeEach
  void setup() {
    when(store.tx(any())).thenAnswer(i -> i.<Supplier<?>>getArgument(0).get());
    when(store.byId("session", sid, true)).thenReturn(session);
    when(store.get("account", account, false)).thenReturn(user);
    when(permissions.resolve(tenant, account, "admin"))
        .thenReturn(Set.of("workspace.agents.write"));
    when(grants.withGrant(eq(task), any())).thenAnswer(i -> i.<Supplier<?>>getArgument(1).get());
    when(grants.set(any()))
        .thenReturn(CloudGrant.newBuilder().setTarget(target).setRevision(1).build());
  }

  @Test
  void portalProfileUsesOnlyTheCurrentProviderAndPreservesEmployeeNumber() {
    user.put("displayName", "张三").put("avatarUrl", "https://example.org/avatar");
    var request =
        CheckAccessRequest.newBuilder()
            .setActor(portal)
            .setTarget(target)
            .setIncludeProfile(true)
            .build();
    when(grants.check(portal, target))
        .thenReturn(
            CloudGrant.newBuilder().setTarget(target).setRevision(3).setMemberId(account).build());
    var team = asValue(edge, () -> auth.checkedAccess(request, grants)).getProfile();
    assertEquals("张三", team.getDisplayName());
    assertEquals("https://example.org/avatar", team.getAvatarUrl());
    assertEquals("", team.getEmployeeId());
    denied(
        CommonErrors.FORBIDDEN,
        () ->
            as(
                edge,
                () -> auth.checkedAccess(request.toBuilder().setActor(admin).build(), grants)));
    sessions.uacValidator(row -> true);
    session.put("uacCredentialId", id());
    session.set("uacSessionBinding", Json.object("providerId", provider, "sourceSessionId", sid));
    when(store.matching("identity", "accountId", account))
        .thenReturn(
            List.of(
                Json.object("accountId", account, "providerId", id(), "subject", "other"),
                Json.object("accountId", account, "providerId", provider, "subject", "001234")));
    var uacView = asValue(edge, () -> auth.checkedAccess(request, grants)).getProfile();
    assertEquals("001234", uacView.getEmployeeId());
  }

  @Test
  void personalMarketRefreshesOnlyTheLivePortalProjectionAndNeverTouchesIdle() {
    var kv = mock(SessionKv.class);
    var tokens = mock(TokenService.class);
    var manager = new SessionManager(store, kv, tokens, clock, null, null);
    var service =
        new IamGrpcCloudDsh(
            new CloudDshAuthorization(
                store, manager, uac, permissions, new CredentialInstallationScope(tenant), clock),
            grants);
    var request =
        CheckAccessRequest.newBuilder()
            .setActor(portal)
            .setTarget(target)
            .setCatalogRevision(2)
            .build();
    var grant =
        CloudGrant.newBuilder().setTarget(target).setRevision(2).setMemberId(account).build();
    when(grants.check(portal, target)).thenReturn(grant);
    session.put("authTime", now.minusSeconds(100).toString());
    session.put("accessTokenExpiresAt", now.minusSeconds(1).toString());
    var old = session.path("idleExpiresAt").asString();
    var expiry = now.plusSeconds(120);
    var issued = new TokenService.IssuedToken(Secrets.random(), expiry);
    when(tokens.issueAccess(
            eq(tenant),
            eq(account),
            eq("auriga"),
            eq("user"),
            eq("portal"),
            eq(UUID.fromString(sid)),
            isNull(),
            any(),
            isNull(),
            eq("openid"),
            eq("member"),
            isNull(),
            eq(Instant.parse(old))))
        .thenReturn(issued);
    as(
        edge,
        () -> {
          service.checkAccess(request.toBuilder().clearCatalogRevision().build(), observer());
          denied(
              CommonErrors.FORBIDDEN,
              () -> service.checkAccess(request.toBuilder().setActor(admin).build(), observer()));
          denied(
              CommonErrors.NOT_FOUND,
              () ->
                  service.checkAccess(
                      request.toBuilder().setCatalogRevision(1).build(), observer()));
          verifyNoInteractions(kv);
          service.checkAccess(request, observer());
          service.checkAccess(request, observer());
          verify(kv)
              .put(
                  eq(session.path("cookieHash").asString()),
                  argThat(
                      p ->
                          p.path("accessToken").asString().equals(issued.accessToken())
                              && p.path("accessTokenExpiresAt").asString().equals(expiry.toString())
                              && p.path("idleExpiresAt").asString().equals(old)));
          assertEquals(old, session.path("idleExpiresAt").asString());
          session.put("revoked", true);
          denied(CommonErrors.UNAUTHENTICATED, () -> service.checkAccess(request, observer()));
        });
  }

  @Test
  void onlyInternalEdgeCanDelegateTheInstalledTenant() {
    GrpcAuthorizationCheck.verify(List.of(grpc), Set.of());
    denied(CommonErrors.UNAUTHENTICATED, () -> TenantContext.run(tenant, () -> list(portal)));
    for (var caller :
        List.of(
            caller("svc:agent", TenantContext.PLATFORM_TENANT, PrincipalType.INTERNAL_SERVICE),
            caller("svc:edge", tenant, PrincipalType.INTERNAL_SERVICE),
            caller("svc:edge", TenantContext.PLATFORM_TENANT, PrincipalType.SERVICE_ACCOUNT))) {
      as(
          caller,
          () -> {
            denied(CommonErrors.FORBIDDEN, () -> list(portal));
            denied(CommonErrors.FORBIDDEN, () -> grpc.setAccess(set, observer()));
            denied(
                CommonErrors.FORBIDDEN,
                () ->
                    grpc.checkAccess(
                        CheckAccessRequest.newBuilder().setActor(portal).setTarget(target).build(),
                        observer()));
            denied(CommonErrors.FORBIDDEN, () -> grpc.taskIdentity(task, observer()));
          });
    }
    RequestContext.start("missing", null)
        .withPrincipal(edge)
        .run(() -> denied(CommonErrors.FORBIDDEN, () -> list(portal)));
    UUID other = UUID.randomUUID();
    var foreign = portal.toBuilder().setTenantId(other.toString()).build();
    as(
        edge,
        () -> {
          denied(CommonErrors.FORBIDDEN, () -> list(foreign));
          TenantContext.run(other, () -> denied(CommonErrors.FORBIDDEN, () -> list(foreign)));
        });
    verifyNoInteractions(store, grants);
  }

  @Test
  void sessionMustBeLivePersonalAndMatchAllActorFields() {
    as(
        edge,
        () -> {
          list(portal);
          verify(grants).list(portal);
          denied(CommonErrors.UNAUTHENTICATED, () -> list(admin));
          denied(
              CommonErrors.UNAUTHENTICATED,
              () -> list(portal.toBuilder().setAccountId(id()).build()));
          denied(
              CommonErrors.UNAUTHENTICATED,
              () -> list(portal.toBuilder().setSessionId(id()).build()));
          denied(
              CommonErrors.FORBIDDEN, () -> list(portal.toBuilder().setAudienceValue(19).build()));
          denied(
              CommonErrors.VALIDATION_FAILED,
              () -> list(portal.toBuilder().setSessionId("0-0-0-0-1").build()));
          for (String field :
              List.of("managedInstance", "kind", "sessionId", "tenantId", "id", "accountId")) {
            var old = session.get(field);
            session.put(field, id());
            denied(CommonErrors.UNAUTHENTICATED, () -> list(portal));
            if (old == null) session.remove(field);
            else session.set(field, old);
          }
          user.put("status", "disabled");
          denied(CommonErrors.UNAUTHENTICATED, () -> grpc.taskIdentity(task, observer()));
          user.put("status", "active");
          session.put("revoked", true);
          denied(CommonErrors.UNAUTHENTICATED, () -> grpc.taskIdentity(task, observer()));
          session.put("revoked", false).put("idleExpiresAt", now.toString());
          denied(CommonErrors.UNAUTHENTICATED, () -> grpc.taskIdentity(task, observer()));
          session
              .put("idleExpiresAt", now.plusSeconds(1).toString())
              .put("expiresAt", now.toString());
          denied(CommonErrors.UNAUTHENTICATED, () -> grpc.taskIdentity(task, observer()));
          verifyNoMoreInteractions(grants);
        });
  }

  @Test
  void writesRequireLivePermissionFreshStepUpAndAnActiveLocalAccount() {
    as(
        edge,
        () -> {
          denied(
              CommonErrors.FORBIDDEN,
              () -> grpc.setAccess(set.toBuilder().setActor(portal).build(), observer()));
          session.put("audience", "admin");
          list(admin);
          denied(
              CommonErrors.FORBIDDEN,
              () -> grpc.taskIdentity(task.toBuilder().setActor(admin).build(), observer()));
          denied(CommonErrors.NOT_FOUND, () -> grpc.setAccess(set, observer()));
          var assigned = Json.object("id", recipient, "status", "disabled");
          when(store.get("account", recipient, false)).thenReturn(assigned);
          denied(CommonErrors.NOT_FOUND, () -> grpc.setAccess(set, observer()));
          assigned.put("status", "active");
          grpc.setAccess(set, observer());
          verify(grants).set(set);
          grpc.setAccess(set.toBuilder().clearMemberId().build(), observer());
          when(permissions.resolve(tenant, account, "admin"))
              .thenReturn(Set.of("org.members.read"));
          denied(CommonErrors.FORBIDDEN, () -> list(admin));
          denied(
              CommonErrors.FORBIDDEN,
              () ->
                  grpc.checkAccess(
                      CheckAccessRequest.newBuilder().setActor(admin).setTarget(target).build(),
                      observer()));
          denied(CommonErrors.FORBIDDEN, () -> grpc.setAccess(set, observer()));
          verify(grants, times(2)).set(any());
        });
  }

  @Test
  void renameRequiresLiveMaintenanceAuthority() {
    var rename =
        RenameAgentRequest.newBuilder()
            .setActor(admin)
            .setTarget(target)
            .setName("网络助手")
            .build();
    when(grants.rename(rename)).thenReturn(RenameAgentResponse.getDefaultInstance());
    as(
        edge,
        () -> {
          denied(
              CommonErrors.FORBIDDEN,
              () -> grpc.renameAgent(rename.toBuilder().setActor(portal).build(), observer()));
          session.put("audience", "admin");
          grpc.renameAgent(rename, observer());
          when(permissions.resolve(tenant, account, "admin")).thenReturn(Set.of());
          denied(CommonErrors.FORBIDDEN, () -> grpc.renameAgent(rename, observer()));
          verify(grants).rename(rename);
        });
  }

  @Test
  void sharingChangesRequireTheSameLiveMaintenanceAuthorityAsPersonalAssignment() {
    var add =
        SetSharingRequest.newBuilder()
            .setActor(admin.toBuilder().setSupportsShared(true))
            .setTarget(target)
            .setExpectedRevision(1)
            .setAddMemberId(recipient)
            .build();
    var remove = add.toBuilder().setRemoveMemberId(recipient).build();
    var toggle = add.toBuilder().setMultiUser(true).build();
    when(grants.setSharing(any())).thenReturn(CloudGrant.newBuilder().setTarget(target).build());
    as(
        edge,
        () -> {
          denied(
              CommonErrors.FORBIDDEN,
              () -> grpc.setSharing(add.toBuilder().setActor(portal).build(), observer()));
          session.put("audience", "admin");
          grpc.setSharing(toggle, observer());
          var assigned = Json.object("id", recipient, "status", "disabled");
          when(store.get("account", recipient, false)).thenReturn(assigned);
          denied(CommonErrors.NOT_FOUND, () -> grpc.setSharing(add, observer()));
          grpc.setSharing(remove, observer());
          assigned.put("status", "active");
          grpc.setSharing(add, observer());
          when(permissions.resolve(tenant, account, "admin"))
              .thenReturn(Set.of("org.members.read"));
          denied(CommonErrors.FORBIDDEN, () -> grpc.setSharing(remove, observer()));
          verify(grants).setSharing(toggle);
          verify(grants).setSharing(remove);
          verify(grants).setSharing(add);
          verify(grants, times(3)).setSharing(any());
        });
  }

  @Test
  void ordinaryIdentityIsExplicitlyAbsentAndExpiresAtTheEarliestDeadline() {
    as(
        edge,
        () -> {
          var absent = identity();
          assertEquals(SHARED_ENTERPRISE_CREDENTIAL_STATE_ABSENT, absent.getState());
          assertTrue(absent.getToken().isEmpty() && absent.getEmpNo().isEmpty());
          assertEquals(0, absent.getCredentialVersion());
          assertEquals(now.plusSeconds(300).getEpochSecond(), absent.getExpiresAt().getSeconds());
          session.put("expiresAt", now.plusSeconds(60).toString());
          assertEquals(
              now.plusSeconds(60).getEpochSecond(), identity().getExpiresAt().getSeconds());
          session.set("uacSessionBinding", Json.object());
          denied(CommonErrors.UNAUTHENTICATED, this::identity);
          verifyNoInteractions(cipher);
        });
  }

  @Test
  void currentUacMaterialIsReadOnlyAfterTheGrantCheckAndNeverDowngraded() {
    String cid = id();
    session.put("uacCredentialId", cid).put("authGeneration", 7);
    var binding = Json.object("sourceSessionId", sid, "providerId", provider, "authGeneration", 7);
    session.set("uacSessionBinding", binding);
    var credential =
        Json.object(
            "accountId",
            account,
            "providerId",
            provider,
            "invalid",
            false,
            "version",
            1,
            "updatedAt",
            now.toString(),
            "envelope",
            Json.object());
    var secret = Json.object("empNo", "alice", "token", Secrets.random());
    when(store.get("idp_provider", provider, false)).thenReturn(Json.object("enabled", true));
    when(store.byId("uac_credential", cid, false)).thenReturn(credential);
    when(cipher.decrypt(any(), eq(tenant), eq(UUID.fromString(provider))))
        .thenAnswer(i -> secret.toString());
    as(
        edge,
        () -> {
          var first = identity();
          assertEquals(SHARED_ENTERPRISE_CREDENTIAL_STATE_AVAILABLE, first.getState());
          assertEquals("alice", first.getEmpNo());
          assertTrue(first.getToken().equals(secret.path("token").asString()));
          assertEquals(1, first.getCredentialVersion());
          secret.put("token", Secrets.random());
          credential.put("version", 2);
          var second = identity();
          assertTrue(
              !first.getToken().equals(second.getToken())
                  && second.getToken().equals(secret.path("token").asString()));
          assertEquals(2, second.getCredentialVersion());
          assertEquals(now.toString(), second.getUpdatedAt());
          binding.put("sourceSessionId", id());
          denied(CommonErrors.UNAUTHENTICATED, this::identity);
          binding.put("sourceSessionId", sid);
          credential.put("invalid", true);
          denied(CommonErrors.UNAUTHENTICATED, this::identity);
          credential.put("invalid", false).put("accountId", id());
          denied(CommonErrors.UNAUTHENTICATED, this::identity);
          credential.put("accountId", account);
          secret.put("token", "");
          denied(CommonErrors.UNAUTHENTICATED, this::identity);
          session.remove("uacSessionBinding");
          denied(CommonErrors.UNAUTHENTICATED, this::identity);
          session.set("uacSessionBinding", binding);
          when(store.get("idp_provider", provider, false))
              .thenReturn(Json.object("enabled", false));
          denied(CommonErrors.UNAUTHENTICATED, this::identity);
          when(store.get("idp_provider", provider, false)).thenReturn(Json.object("enabled", true));
          doThrow(new IllegalArgumentException(Secrets.random()))
              .when(cipher)
              .decrypt(any(), eq(tenant), eq(UUID.fromString(provider)));
          var unavailable = denied(CommonErrors.UNAVAILABLE, this::identity);
          assertNull(unavailable.getCause());
          assertTrue(unavailable.params().isEmpty());
          doThrow(new AurigaException(CommonErrors.NOT_FOUND))
              .when(grants)
              .withGrant(eq(task), any());
          clearInvocations(cipher);
          denied(CommonErrors.NOT_FOUND, this::identity);
          verifyNoInteractions(cipher);
        });
  }

  private TaskIdentityResponse identity() {
    var out = new java.util.concurrent.atomic.AtomicReference<TaskIdentityResponse>();
    grpc.taskIdentity(
        task,
        new StreamObserver<>() {
          public void onNext(TaskIdentityResponse response) {
            out.set(response);
          }

          public void onError(Throwable e) {
            fail(e);
          }

          public void onCompleted() {}
        });
    return out.get();
  }

  @Test
  void cloudModelUsesTheOperatorAndAnIsolatedShortLivedAiDevice() throws Exception {
    var key =
        new com.nimbusds.jose.jwk.gen.ECKeyGenerator(com.nimbusds.jose.jwk.Curve.P_256)
            .keyID(id())
            .generate();
    var keys = mock(SigningKeys.class);
    when(keys.current()).thenReturn(key);
    when(keys.jwks())
        .thenReturn(Json.object("keys", List.of(Json.read(key.toPublicJWK().toJSONString()))));
    var tokens =
        new TokenService(
            keys,
            new ContractSchemas(),
            permissions,
            clock,
            "https://issuer.example.com",
            Map.of());
    var devices = new DeviceAccessAuthority(store, sessions, tokens);
    var backing = new IamNetworkAuthority(store, devices, null, clock, Set.of());
    var model = new IamGrpcCloudDsh(auth, grants, backing, null, tokens, null);
    var directory = mock(EffectivePermissionsProvider.class);
    var ai = new DeviceAiAccessAuthority(devices, tokens, directory, clock);
    when(directory.getEffectivePermissions(any()))
        .thenReturn(
            auriga.contracts.org.v1.GetEffectivePermissionsResponse.newBuilder()
                .setStatus(auriga.contracts.org.v1.MemberStatus.MEMBER_STATUS_ACTIVE)
                .setMemberType(auriga.contracts.org.v1.MemberType.MEMBER_TYPE_MEMBER)
                .addPermissions(DeviceAiResource.INVOKE)
                .build());
    when(permissions.resolve(tenant, account, "device"))
        .thenReturn(Set.of(DeviceAiResource.INVOKE, "workspace.agents.write"));
    var rows = new HashMap<String, ObjectNode>();
    when(store.insert(anyString(), anyString(), any(), any()))
        .thenAnswer(
            i -> {
              ObjectNode row = i.getArgument(2);
              String id = i.getArgument(1);
              row.put("id", id);
              rows.put(id, row);
              return row;
            });
    when(store.get(eq("device"), anyString(), anyBoolean()))
        .thenAnswer(i -> rows.get(i.getArgument(1)));
    when(store.byId(eq("session"), argThat(id -> !sid.equals(id)), eq(true)))
        .thenAnswer(i -> rows.get(i.getArgument(1)));
    for (var actor : List.of(admin, portal)) {
      rows.clear();
      boolean maintenance = actor.equals(admin);
      session.put("audience", maintenance ? "admin" : "portal");
      var device = CloudDshAuthorization.modelDevice(actor, target);
      var req =
          IssueCloudModelTokenRequest.newBuilder()
              .setActor(actor)
              .setTarget(target)
              .setRevision(3)
              .setCloudDeviceId(device)
              .build();
      when(grants.check(actor, target))
          .thenReturn(
              CloudGrant.newBuilder()
                  .setTarget(target)
                  .setRevision(3)
                  .setMemberId(maintenance ? recipient : account)
                  .build());
      StreamObserver<IssueCloudModelTokenResponse> output = observer();
      as(edge, () -> model.issueCloudModelToken(req, output));
      var capture = org.mockito.ArgumentCaptor.forClass(IssueCloudModelTokenResponse.class);
      verify(output).onNext(capture.capture());
      var result = capture.getValue();
      assertEquals(
          now.plusSeconds(300 - TokenService.ACCESS_EXP_SKEW_SECONDS).getEpochSecond(),
          result.getExpiresAt().getSeconds());
      assertEquals("cloud_model", rows.get(device).path("kind").asString());
      var me = new IamMeController(store, sessions, null, null, null, clock, tokens);
      when(store.all("device")).thenReturn(List.of(rows.get(device)));
      assertEquals(
          0,
          asValue(caller(account, tenant, PrincipalType.USER), me::devices).path("items").size());
      var identity = asValue(edge, () -> ai.access(result.getAccessToken()));
      assertNotNull(identity);
      assertEquals(account, identity.account());
      assertEquals(device, identity.device());
      user.put("status", "disabled");
      rows.get(device).put("revoked", true);
      assertNull(asValue(edge, () -> ai.access(result.getAccessToken())));
      user.put("status", "active");
      var next = actor.toBuilder().setSessionId(id()).build();
      var login =
          session.deepCopy().put("id", next.getSessionId()).put("sessionId", next.getSessionId());
      when(store.byId("session", next.getSessionId(), true)).thenReturn(login);
      var grant = grants.check(actor, target);
      when(grants.check(next, target)).thenReturn(grant);
      var fresh = CloudDshAuthorization.modelDevice(next, target);
      assertNotEquals(device, fresh);
      var renewed = req.toBuilder().setActor(next).setCloudDeviceId(fresh).build();
      var issued = asValue(edge, () -> auth.issueModelToken(renewed, grants, backing, tokens));
      assertNotNull(asValue(edge, () -> ai.access(issued.accessToken())));
      assertNull(asValue(edge, () -> ai.access(result.getAccessToken())));
    }
  }

  @Test
  void cloudModelRefusesStaleRevokedOrMismatchedRequestsBeforeCreatingDevices() {
    var req =
        IssueCloudModelTokenRequest.newBuilder()
            .setActor(portal)
            .setTarget(target)
            .setRevision(5)
            .setCloudDeviceId(CloudDshAuthorization.modelDevice(portal, target))
            .build();
    var backing = mock(IamNetworkAuthority.class);
    var tokens = mock(TokenService.class);
    when(grants.check(portal, target))
        .thenReturn(
            CloudGrant.newBuilder().setTarget(target).setMemberId(account).setRevision(5).build());
    as(
        edge,
        () -> {
          denied(CommonErrors.FORBIDDEN, () -> auth.issueModelToken(req, grants, backing, tokens));
          when(permissions.resolve(tenant, account, "device"))
              .thenReturn(Set.of(DeviceAiResource.INVOKE));
          denied(
              CommonErrors.NOT_FOUND,
              () ->
                  auth.issueModelToken(
                      req.toBuilder().setRevision(4).build(), grants, backing, tokens));
          denied(
              CommonErrors.FORBIDDEN,
              () ->
                  auth.issueModelToken(
                      req.toBuilder().setCloudDeviceId(id()).build(), grants, backing, tokens));
          session.put("revoked", true);
          denied(
              CommonErrors.UNAUTHENTICATED,
              () -> auth.issueModelToken(req, grants, backing, tokens));
        });
    verifyNoInteractions(backing);
  }

  @Test
  void cloudNetworkAuthorizeChecksGrantRevisionAndMemberOwnership() {
    var grant =
        CloudGrant.newBuilder().setTarget(target).setRevision(3).setMemberId(account).build();
    when(grants.check(portal, target)).thenReturn(grant);
    var authorized = asValue(edge, () -> auth.authorizeNetwork(portal, target, 3, grants));
    assertEquals(account, authorized.accountId());
    assertEquals(now.plusSeconds(300), authorized.expiresAt());

    // Stale revision is rejected.
    denied(
        CommonErrors.NOT_FOUND,
        () -> as(edge, () -> auth.authorizeNetwork(portal, target, 2, grants)));

    // Portal grant owned by another member is rejected.
    var other =
        CloudGrant.newBuilder().setTarget(target).setRevision(3).setMemberId(recipient).build();
    when(grants.check(portal, target)).thenReturn(other);
    denied(
        CommonErrors.NOT_FOUND,
        () -> as(edge, () -> auth.authorizeNetwork(portal, target, 3, grants)));

    // Admin maintenance is allowed with matching revision even when unassigned.
    session.put("audience", "admin");
    var adminGrant = CloudGrant.newBuilder().setTarget(target).setRevision(5).build();
    when(grants.check(admin, target)).thenReturn(adminGrant);
    var adminAuthorized = asValue(edge, () -> auth.authorizeNetwork(admin, target, 5, grants));
    assertEquals(account, adminAuthorized.accountId());

    // Admin maintenance of an exclusive assigned instance anchors ownership to the active assignee.
    when(store.get("account", recipient, false))
        .thenReturn(Json.object("id", recipient, "status", "active"));
    var exclusiveGrant =
        CloudGrant.newBuilder().setTarget(target).setRevision(6).setMemberId(recipient).build();
    when(grants.check(admin, target)).thenReturn(exclusiveGrant);
    var anchored = asValue(edge, () -> auth.authorizeNetwork(admin, target, 6, grants));
    assertEquals(recipient, anchored.accountId());
  }

  @Test
  void cloudBackingSessionNeverProjectsEmptyCookieHashOrAppearsInUserSessions() {
    var kv = mock(SessionKv.class);
    var manager =
        new SessionManager(
            store,
            kv,
            null,
            clock,
            mock(auriga.common.events.EventPublisher.class),
            mock(auriga.common.audit.AuditLogger.class));
    String cloudSid = id();
    ObjectNode cloudSession =
        Json.object(
            "id",
            cloudSid,
            "sessionId",
            cloudSid,
            "tenantId",
            tenant.toString(),
            "accountId",
            account,
            "audience",
            "portal",
            "kind",
            "cloud_dsh",
            "revoked",
            false,
            "expiresAt",
            now.plusSeconds(1200).toString(),
            "idleExpiresAt",
            now.plusSeconds(300).toString());
    when(store.all("session")).thenReturn(List.of(session, cloudSession));
    when(store.byId("session", cloudSid, true)).thenReturn(cloudSession);
    TenantContext.run(
        tenant,
        () -> {
          assertEquals(1, manager.userSessions(account).size());
          assertEquals(sid, manager.userSessions(account).getFirst().path("id").asString());
          manager.permissionsChanged(account);
          manager.revokeOne(cloudSession, "test");
        });
    verify(kv, never()).put(eq(""), any());
    verify(kv, never()).delete(eq(""));
  }

  @Test
  void cloudNetworkGrpcValidatesAvailabilityAndInputs() {
    String device = id();
    var registerReq =
        RegisterCloudNetworkNodeRequest.newBuilder()
            .setActor(portal)
            .setTarget(target)
            .setRevision(1)
            .setCloudDeviceId(device)
            .build();
    // Two-arg constructor without networkAuthority fails closed with UNAVAILABLE.
    denied(
        CommonErrors.UNAVAILABLE,
        () -> as(edge, () -> grpc.registerCloudNetworkNode(registerReq, observer())));

    var ticketReq =
        PrepareCloudNetworkTicketRequest.newBuilder()
            .setActor(portal)
            .setTarget(target)
            .setRevision(1)
            .setCloudDeviceId(device)
            .setNode("42")
            .build();
    denied(
        CommonErrors.UNAVAILABLE,
        () -> as(edge, () -> grpc.prepareCloudNetworkTicket(ticketReq, observer())));
  }

  private <T> T asValue(AurigaPrincipal caller, Supplier<T> work) {
    var out = new java.util.concurrent.atomic.AtomicReference<T>();
    as(caller, () -> out.set(work.get()));
    return out.get();
  }

  private void list(CloudActor actor) {
    grpc.listAccess(ListAccessRequest.newBuilder().setActor(actor).build(), observer());
  }

  private void as(AurigaPrincipal caller, Runnable work) {
    TenantContext.run(
        tenant, () -> RequestContext.start("test", null).withPrincipal(caller).run(work));
  }

  private static AurigaPrincipal caller(String subject, UUID tenant, PrincipalType type) {
    return new AurigaPrincipal(
        subject,
        tenant,
        type,
        TokenContext.SERVICE,
        null,
        null,
        null,
        List.of("admin"),
        Set.of("workspace.agents.write"),
        null,
        null,
        id());
  }

  private static AurigaException denied(ErrorCode expected, Runnable work) {
    var e = assertThrows(AurigaException.class, work::run);
    assertEquals(expected, e.errorCode());
    return e;
  }

  @SuppressWarnings("unchecked")
  private static <T> StreamObserver<T> observer() {
    return mock(StreamObserver.class);
  }

  private static String id() {
    return UUID.randomUUID().toString();
  }
}
