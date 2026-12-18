package auriga.iam;

import static auriga.contracts.iam.v1.SessionAudience.*;
import static auriga.contracts.iam.v1.SharedEnterpriseCredentialState.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.audit.OutboxAuditLogger;
import auriga.common.context.*;
import auriga.common.error.*;
import auriga.common.events.*;
import auriga.common.persistence.*;
import auriga.common.security.*;
import auriga.contracts.iam.v1.SessionAudience;
import auriga.contracts.org.v1.*;
import auriga.contracts.workspace.v1.*;
import auriga.iam.api.CredentialInstallationScope;
import auriga.testsupport.PostgresExtension;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.app.CloudDshService;
import auriga.workspace.persistence.WorkspaceStore;
import java.security.SecureRandom;
import java.time.*;
import java.util.*;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.jdbc.core.JdbcTemplate;

/** Real IAM and Workspace transactions use separate runtime roles and tenant scopes. */
@ExtendWith(PostgresExtension.class)
class CloudDshCombinedPostgresTest {
  private final Clock clock = Clock.fixed(Instant.parse("2026-11-15T00:00:00Z"), ZoneOffset.UTC);
  private final UUID tenant = UUID.randomUUID(), provider = UUID.randomUUID();
  private final CloudActor admin = actor(SESSION_AUDIENCE_ADMIN),
      portal = actor(SESSION_AUDIENCE_PORTAL);
  private final String credential = UUID.randomUUID().toString();

  private IamStore iam;
  private WorkspaceStore workspace;
  private CloudDshService grants;
  private UacSessions uac;
  private CloudDshAuthorization auth;

  @Test
  void liveSessionAndGrantFenceCredentialRotationWithoutCopyingSecretsToWorkspace() {
    setup();
    var edge =
        new AurigaPrincipal(
            "svc:edge",
            TenantContext.PLATFORM_TENANT,
            PrincipalType.INTERNAL_SERVICE,
            TokenContext.SERVICE,
            null,
            null,
            null,
            List.of(),
            Set.of(),
            null,
            null,
            null);

    TenantContext.run(
        tenant,
        () -> RequestContext.start("cloud", null).withPrincipal(edge).run(this::verifyLifecycle));
  }

  private void verifyLifecycle() {
    iam.tx(
        () -> {
          iam.insert("idp_provider", provider.toString(), Json.object("enabled", true), null);
          createSession(iam, admin, "admin");
          createSession(iam, portal, "portal");
          return null;
        });
    var target =
        CloudTarget.newBuilder()
            .setInstanceId(UUID.randomUUID().toString())
            .setDeploymentId("a".repeat(64))
            .build();
    var set =
        SetAccessRequest.newBuilder()
            .setActor(admin)
            .setTarget(target)
            .setMemberId(portal.getAccountId())
            .build();
    var task =
        TaskIdentityRequest.newBuilder().setActor(portal).setTarget(target).setRevision(1).build();
    String first = Secrets.random(), next = Secrets.random();

    assertEquals(1, auth.set(set, grants).getRevision());
    assertEquals(
        SHARED_ENTERPRISE_CREDENTIAL_STATE_ABSENT, auth.taskIdentity(task, grants).getState());
    attachCredential(first);
    assertTrue(first.equals(auth.taskIdentity(task, grants).getToken()));
    iam.tx(
        () -> {
          var row = iam.byId("uac_credential", credential, true);
          row.put("version", 2)
              .set(
                  "envelope",
                  uac.seal(Json.object("empNo", "alice", "token", next), provider.toString()));
          iam.save("uac_credential", row);
          return null;
        });
    var rotated = auth.taskIdentity(task, grants);
    assertTrue(next.equals(rotated.getToken()));
    assertEquals(2, rotated.getCredentialVersion());

    assertEquals(
        2,
        auth.set(set.toBuilder().setExpectedRevision(1).clearMemberId().build(), grants)
            .getRevision());
    assertEquals(
        CommonErrors.NOT_FOUND,
        assertThrows(AurigaException.class, () -> auth.taskIdentity(task, grants)).errorCode());
    var share =
        SetSharingRequest.newBuilder()
            .setActor(admin.toBuilder().setSupportsShared(true))
            .setTarget(target)
            .setExpectedRevision(2);
    assertEquals(3, auth.setSharing(share.setMultiUser(true).build(), grants).getRevision());
    assertEquals(
        4,
        auth.setSharing(
                share.setExpectedRevision(3).setAddMemberId(portal.getAccountId()).build(), grants)
            .getRevision());
    var sharedTask =
        task.toBuilder()
            .setActor(portal.toBuilder().setSupportsShared(true))
            .setRevision(4)
            .build();
    assertTrue(next.equals(auth.taskIdentity(sharedTask, grants).getToken()));
    assertEquals(
        5,
        auth.setSharing(
                share.setExpectedRevision(4).setRemoveMemberId(portal.getAccountId()).build(),
                grants)
            .getRevision());
    assertEquals(
        CommonErrors.NOT_FOUND,
        assertThrows(AurigaException.class, () -> auth.taskIdentity(sharedTask, grants))
            .errorCode());
    iam.tx(
        () -> {
          var row = iam.byId("uac_credential", credential, true);
          row.put("invalid", true);
          iam.save("uac_credential", row);
          return null;
        });
    assertEquals(
        CommonErrors.UNAUTHENTICATED,
        assertThrows(AurigaException.class, () -> auth.taskIdentity(task, grants)).errorCode());
    var records =
        workspace.tx(
            () ->
                workspace.jdbc.queryForList(
                    "SELECT envelope FROM outbox_event WHERE tenant_id=? AND event_type='audit.recorded'",
                    String.class,
                    tenant));
    assertEquals(9, records.size());
    assertTrue(
        records.stream()
            .noneMatch(r -> r.contains(first) || r.contains(next) || r.contains("alice")));
  }

  private void attachCredential(String token) {
    iam.tx(
        () -> {
          var row = iam.byId("session", portal.getSessionId(), true);
          iam.insert(
              "uac_credential",
              credential,
              Json.object(
                  "providerId",
                  provider.toString(),
                  "kind",
                  "credential",
                  "accountId",
                  portal.getAccountId(),
                  "invalid",
                  false,
                  "version",
                  1,
                  "updatedAt",
                  clock.instant().toString(),
                  "envelope",
                  uac.seal(Json.object("empNo", "alice", "token", token), provider.toString())),
              null);
          row.put("uacCredentialId", credential).put("authGeneration", 1);
          row.set(
              "uacSessionBinding",
              Json.object(
                  "sourceSessionId",
                  portal.getSessionId(),
                  "providerId",
                  provider.toString(),
                  "authGeneration",
                  1));
          iam.save("session", row);
          return null;
        });
  }

  private void setup() {
    var iamData = migrate("iam");
    var workspaceData = migrate("workspace");
    iam = new IamStore(new JdbcTemplate(iamData), new TenantTransactionManager(iamData));
    workspace =
        new WorkspaceStore(
            new JdbcTemplate(workspaceData), new TenantTransactionManager(workspaceData));
    var events =
        new OutboxEventPublisher(
            workspace.jdbc, "workspace", "workspace", new EventSchemas(), Json.MAPPER, clock, null);
    var org = mock(WorkspaceInputs.class);
    when(org.member(tenant, UUID.fromString(portal.getAccountId())))
        .thenReturn(
            Member.newBuilder()
                .setTenantId(tenant.toString())
                .setAccountId(portal.getAccountId())
                .setMemberType(MemberType.MEMBER_TYPE_MEMBER)
                .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE)
                .build());
    grants = new CloudDshService(workspace, org, new OutboxAuditLogger(events));

    var sessions = new SessionManager(iam, mock(SessionKv.class), null, clock, null, null);
    byte[] key = new byte[32];
    new SecureRandom().nextBytes(key);
    var cipher =
        new UacCredentialCipher(
            new ContractSchemas(),
            Json.object("activeKeyId", "test", "decryptKeyIds", List.of("test"), "revision", 0),
            Map.of("test", Base64.getEncoder().encodeToString(key)));
    uac = new UacSessions(iam, cipher, null, null, sessions, clock, null);
    auth =
        new CloudDshAuthorization(
            iam,
            sessions,
            uac,
            (tid, account, audience) ->
                tenant.equals(tid)
                        && admin.getAccountId().equals(account)
                        && "admin".equals(audience)
                    ? Set.of("workspace.placements.write")
                    : Set.of(),
            new CredentialInstallationScope(tenant),
            clock);
  }

  private void createSession(IamStore store, CloudActor actor, String audience) {
    var expires = clock.instant().plusSeconds(1800);
    store.insert("account", actor.getAccountId(), Json.object("status", "active"), null);
    store.insert(
        "session",
        actor.getSessionId(),
        Json.object(
            "sessionId",
            actor.getSessionId(),
            "tenantId",
            tenant.toString(),
            "accountId",
            actor.getAccountId(),
            "providerId",
            provider.toString(),
            "audience",
            audience,
            "revoked",
            false,
            "cookieHash",
            Secrets.hash(Secrets.random()),
            "stepUpAt",
            clock.instant().toString(),
            "expiresAt",
            expires.toString(),
            "idleExpiresAt",
            expires.toString()),
        expires);
  }

  private CloudActor actor(SessionAudience audience) {
    return CloudActor.newBuilder()
        .setTenantId(tenant.toString())
        .setAccountId(UUID.randomUUID().toString())
        .setSessionId(UUID.randomUUID().toString())
        .setAudience(audience)
        .build();
  }

  private static DataSource migrate(String schema) {
    var roles =
        PostgresExtension.serviceRoles(
            CloudDshCombinedPostgresTest.class,
            "cloud_" + schema + "_owner",
            "cloud_" + schema + "_app",
            schema);
    CommonMigrations.migrate(roles.owner().dataSource(), schema);
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas(schema)
                .defaultSchema(schema)
                .locations("classpath:db/" + schema)
                .load())
        .migrate();
    return roles.runtime().dataSource();
  }
}
