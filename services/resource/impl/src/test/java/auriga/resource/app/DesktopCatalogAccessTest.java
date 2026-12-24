package auriga.resource.app;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.security.AurigaPrincipal;
import auriga.common.security.PrincipalType;
import auriga.common.security.TokenContext;
import auriga.contracts.org.v1.*;
import auriga.iam.api.DevicePermissionAuthority;
import auriga.resource.api.ResourceAccessInputs;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;

class DesktopCatalogAccessTest {
  private static final UUID TENANT = UUID.fromString("019a0000-0000-7000-8000-000000000001");
  private static final UUID AUTHOR = UUID.fromString("019a0000-0000-7000-8000-000000000010");
  private static final UUID ADMIN = UUID.fromString("019a0000-0000-7000-8000-000000000020");
  private static final String DEVICE_ID = "019a0000-0000-7000-8000-000000000099";

  private static AurigaPrincipal desktopPrincipal(UUID account) {
    return new AurigaPrincipal(
        account.toString(),
        TENANT,
        PrincipalType.DEVICE,
        TokenContext.DEVICE,
        null,
        DEVICE_ID,
        "member",
        List.of(),
        Set.of(ResourceAccess.READ),
        Instant.now(),
        null,
        "tok-dev");
  }

  private static AurigaPrincipal webAdminPrincipal(UUID account, Set<String> perms) {
    return new AurigaPrincipal(
        account.toString(),
        TENANT,
        PrincipalType.USER,
        TokenContext.ADMIN,
        "sid-admin",
        null,
        "member",
        List.of("admin"),
        perms,
        Instant.now(),
        Instant.now(),
        "tok-admin");
  }

  private static ResourceAccess createAccess(
      Map<UUID, Set<String>> effectivePerms, boolean sessionActive) {
    ResourceAccessInputs inputs =
        new ResourceAccessInputs() {
          @Override
          public Member member(UUID tenant, UUID account) {
            return Member.newBuilder()
                .setTenantId(tenant.toString())
                .setAccountId(account.toString())
                .setDisplayName("User " + account)
                .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE)
                .setMemberType(MemberType.MEMBER_TYPE_MEMBER)
                .build();
          }

          @Override
          public GetEffectivePermissionsResponse permissions(UUID tenant, UUID account) {
            return GetEffectivePermissionsResponse.newBuilder()
                .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE)
                .setMemberType(MemberType.MEMBER_TYPE_MEMBER)
                .addAllPermissions(effectivePerms.getOrDefault(account, Set.of()))
                .build();
          }

          @Override
          public boolean allowPersonalPlugins(UUID tenant) {
            return false;
          }

          @Override
          public String authorDepartment(AurigaPrincipal actor) {
            return "";
          }

          @Override
          public boolean groupExists(UUID tenant, UUID group) {
            return true;
          }
        };
    DevicePermissionAuthority devices =
        new DevicePermissionAuthority() {
          @Override
          public boolean allowed(UUID tenant, String account, String device, String permission) {
            return sessionActive;
          }

          @Override
          public boolean desktopSessionActive(UUID tenant, String account, String device) {
            return sessionActive;
          }
        };
    return new ResourceAccess(inputs, devices);
  }

  @Test
  void desktopAdminAllowedWhenSessionActiveAndOrgGrantsPermission() {
    var access =
        createAccess(
            Map.of(
                AUTHOR,
                Set.of(ResourceAccess.READ, ResourceAccess.UPLOAD),
                ADMIN,
                Set.of(
                    ResourceAccess.READ, "resource.versions.review", "resource.versions.publish")),
            true);
    TenantContext.call(
        TENANT,
        () -> {
          var adminDevice = desktopPrincipal(ADMIN);
          var authorDevice = desktopPrincipal(AUTHOR);

          var rReview = access.catalogAdministrator(adminDevice, "resource.versions.review");
          assertEquals(ADMIN, rReview.account());
          assertFalse(rReview.authorMetadata());
          assertFalse(rReview.governance());
          assertTrue(access.isCatalogPublisher(adminDevice));
          assertTrue(
              access.hasCatalogAdminPermission(
                  adminDevice, "resource.versions.review", "resource.versions.publish"));
          assertEquals(
              ADMIN,
              access
                  .catalogAdministratorAny(
                      adminDevice, "resource.versions.publish", "resource.versions.review")
                  .account());

          // Ordinary author desktop device cannot access admin operations
          assertFalse(access.isCatalogPublisher(authorDevice));
          assertFalse(
              access.hasCatalogAdminPermission(
                  authorDevice, "resource.versions.review", "resource.versions.publish"));
          var ex =
              assertThrows(
                  AurigaException.class,
                  () -> access.catalogAdministrator(authorDevice, "resource.versions.review"));
          assertEquals(CommonErrors.FORBIDDEN, ex.errorCode());

          // Ordinary author desktop device can still use catalogWriter (for own drafts/packages)
          var writer =
              access.catalogWriter(authorDevice, ResourceAccess.UPLOAD, Instant.now(), true);
          assertEquals(AUTHOR, writer.account());
          assertTrue(writer.authorMetadata());
          return null;
        });
  }

  @Test
  void revokedDesktopSessionImmediatelyDeniesDesktopAdmin() {
    var access =
        createAccess(
            Map.of(ADMIN, Set.of("resource.versions.review", "resource.versions.publish")), false);
    TenantContext.call(
        TENANT,
        () -> {
          var adminDevice = desktopPrincipal(ADMIN);
          assertFalse(access.isCatalogPublisher(adminDevice));
          var ex =
              assertThrows(
                  AurigaException.class,
                  () -> access.catalogAdministrator(adminDevice, "resource.versions.publish"));
          assertEquals(CommonErrors.FORBIDDEN, ex.errorCode());
          return null;
        });
  }

  @Test
  void webAdminContextStillRequiresAdminTokenAndPermission() {
    var access =
        createAccess(
            Map.of(ADMIN, Set.of("resource.versions.review", "resource.versions.publish")), true);
    TenantContext.call(
        TENANT,
        () -> {
          var webAdmin = webAdminPrincipal(ADMIN, Set.of("resource.versions.publish"));
          assertTrue(access.isCatalogPublisher(webAdmin));
          assertEquals(
              ADMIN, access.catalogAdministrator(webAdmin, "resource.versions.publish").account());

          var portalUser =
              new AurigaPrincipal(
                  ADMIN.toString(),
                  TENANT,
                  PrincipalType.USER,
                  TokenContext.PORTAL,
                  "sid-portal",
                  null,
                  "member",
                  List.of(),
                  Set.of("resource.versions.publish"),
                  Instant.now(),
                  Instant.now(),
                  "tok-portal");
          assertFalse(access.isCatalogPublisher(portalUser));
          var ex =
              assertThrows(
                  AurigaException.class,
                  () -> access.catalogAdministrator(portalUser, "resource.versions.publish"));
          assertEquals(CommonErrors.FORBIDDEN, ex.errorCode());
          return null;
        });
  }

  @Test
  void revokedOrgPermissionImmediatelyDeniesWebAdminDespiteStaleJwtClaims() {
    var access = createAccess(Map.of(ADMIN, Set.of(ResourceAccess.READ)), true);
    TenantContext.call(
        TENANT,
        () -> {
          var staleAdmin = webAdminPrincipal(ADMIN, Set.of("resource.versions.publish"));
          assertFalse(access.isCatalogPublisher(staleAdmin));
          assertFalse(
              access.hasCatalogAdminPermission(
                  staleAdmin, "resource.versions.review", "resource.versions.publish"));
          var ex =
              assertThrows(
                  AurigaException.class,
                  () ->
                      access.catalogAdministratorAny(
                          staleAdmin, "resource.versions.publish", "resource.versions.review"));
          assertEquals(CommonErrors.FORBIDDEN, ex.errorCode());
          return null;
        });
  }
}
