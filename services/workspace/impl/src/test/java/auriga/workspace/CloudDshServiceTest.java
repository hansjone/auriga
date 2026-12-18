package auriga.workspace;

import static auriga.contracts.iam.v1.SessionAudience.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.audit.AuditLogger;
import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.contracts.org.v1.*;
import auriga.contracts.workspace.v1.*;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.app.CloudDshService;
import auriga.workspace.persistence.WorkspaceStore;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class CloudDshServiceTest {
  private final UUID tenant = UUID.randomUUID(), account = UUID.randomUUID();
  private final CloudActor portal =
      CloudActor.newBuilder()
          .setAccountId(account.toString())
          .setTenantId(tenant.toString())
          .setSessionId(UUID.randomUUID().toString())
          .setAudience(SESSION_AUDIENCE_PORTAL)
          .build();
  private final CloudActor admin = portal.toBuilder().setAudience(SESSION_AUDIENCE_ADMIN).build();
  private final CloudTarget target =
      CloudTarget.newBuilder()
          .setInstanceId(UUID.randomUUID().toString())
          .setDeploymentId("a".repeat(64))
          .build();
  private final WorkspaceStore store = mock(WorkspaceStore.class);
  private final WorkspaceInputs org = mock(WorkspaceInputs.class);
  private final AuditLogger audit = mock(AuditLogger.class);
  private final CloudDshService grants = new CloudDshService(store, org, audit);

  @Test
  void deniesUntrustedTenantWrongAudienceAndMalformedInputsBeforeStorage() {
    TenantContext.run(
        tenant,
        () -> {
          denied(
              CommonErrors.FORBIDDEN,
              () ->
                  grants.list(
                      portal.toBuilder().setTenantId(UUID.randomUUID().toString()).build()));
          denied(
              CommonErrors.FORBIDDEN,
              () -> grants.list(portal.toBuilder().clearAudience().build()));
          denied(CommonErrors.FORBIDDEN, () -> grants.set(set(portal)));
          denied(CommonErrors.FORBIDDEN, () -> grants.withGrant(task(admin), () -> fail()));
          denied(
              CommonErrors.VALIDATION_FAILED,
              () -> grants.check(admin, target.toBuilder().setInstanceId("1-1-1-1-1").build()));
          for (String invalid : new String[] {"", "A".repeat(64), "b".repeat(63), "g".repeat(64)})
            denied(
                CommonErrors.VALIDATION_FAILED,
                () -> grants.check(admin, target.toBuilder().setDeploymentId(invalid).build()));
          denied(
              CommonErrors.VALIDATION_FAILED,
              () -> grants.set(set(admin).toBuilder().setExpectedRevision(-1).build()));
          denied(
              CommonErrors.VALIDATION_FAILED,
              () -> grants.set(set(admin).toBuilder().setMemberId("alice").build()));
          denied(
              CommonErrors.VALIDATION_FAILED,
              () ->
                  grants.withGrant(task(portal).toBuilder().setRevision(0).build(), () -> fail()));
        });
    verifyNoInteractions(store, org, audit);
  }

  @Test
  void membershipMustBeLiveAndBelongToTheTenantAndAccount() {
    var active =
        Member.newBuilder()
            .setTenantId(tenant.toString())
            .setAccountId(account.toString())
            .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE)
            .setMemberType(MemberType.MEMBER_TYPE_MEMBER);
    TenantContext.run(
        tenant,
        () -> {
          for (var invalid :
              new Member[] {
                null,
                active.clone().setStatus(MemberStatus.MEMBER_STATUS_DISABLED).build(),
                active.clone().setStatus(MemberStatus.MEMBER_STATUS_OFFBOARDED).build(),
                active.clone().clearMemberType().build(),
                active.clone().setTenantId(UUID.randomUUID().toString()).build(),
                active.clone().setAccountId(UUID.randomUUID().toString()).build()
              }) {
            when(org.member(tenant, account)).thenReturn(invalid);
            denied(CommonErrors.NOT_FOUND, () -> grants.list(portal));
            denied(CommonErrors.NOT_FOUND, () -> grants.check(portal, target));
            denied(CommonErrors.NOT_FOUND, () -> grants.set(set(admin)));
            denied(CommonErrors.NOT_FOUND, () -> grants.withGrant(task(portal), () -> fail()));
          }
        });
    verifyNoInteractions(store, audit);
  }

  private SetAccessRequest set(CloudActor actor) {
    return SetAccessRequest.newBuilder()
        .setActor(actor)
        .setTarget(target)
        .setMemberId(account.toString())
        .build();
  }

  private TaskIdentityRequest task(CloudActor actor) {
    return TaskIdentityRequest.newBuilder()
        .setActor(actor)
        .setTarget(target)
        .setRevision(1)
        .build();
  }

  private static void denied(ErrorCode expected, Runnable work) {
    assertEquals(expected, assertThrows(AurigaException.class, work::run).errorCode());
  }
}
