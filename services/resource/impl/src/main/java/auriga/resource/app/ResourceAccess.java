package auriga.resource.app;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.security.AurigaPrincipal;
import auriga.common.security.PrincipalType;
import auriga.contracts.org.v1.MemberStatus;
import auriga.contracts.org.v1.MemberType;
import auriga.resource.api.ResourceAccessInputs;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * A fresh authorization snapshot per operation, with no cached JWT membership/group assumptions.
 */
public final class ResourceAccess {
  public static final String READ = "resource.packages.read";
  public static final String UPLOAD = "resource.packages.upload";

  record AuthorSnapshot(String name, String department) {}

  AuthorSnapshot authorSnapshot(AurigaPrincipal actor, Reader reader) {
    return new AuthorSnapshot(
        member(reader.tenant(), reader.account()).getDisplayName(), inputs.authorDepartment(actor));
  }

  Optional<String> displayName(UUID tenant, UUID account) {
    if (tenant == null || account == null) return Optional.empty();
    try {
      String name = member(tenant, account).getDisplayName();
      return name != null && !name.isBlank() ? Optional.of(name) : Optional.empty();
    } catch (RuntimeException e) {
      return Optional.empty();
    }
  }

  private final java.util.function.Predicate<UUID> cloudClient;

  boolean trustedCloud(AurigaPrincipal actor, UUID client) {
    return actor.type() == PrincipalType.USER && cloudClient.test(client);
  }

  private final ResourceAccessInputs inputs;
  private final auriga.iam.api.DevicePermissionAuthority devices;

  public ResourceAccess(ResourceAccessInputs inputs) {
    this(inputs, (tenant, account, device, permission) -> false);
  }

  public ResourceAccess(
      ResourceAccessInputs inputs, auriga.iam.api.DevicePermissionAuthority devices) {
    this(inputs, devices, client -> false);
  }

  public ResourceAccess(
      ResourceAccessInputs inputs,
      auriga.iam.api.DevicePermissionAuthority devices,
      java.util.function.Predicate<UUID> cloudClient) {
    this.cloudClient = cloudClient;
    this.inputs = inputs;
    this.devices = devices;
  }

  public record Reader(
      UUID tenant,
      UUID account,
      boolean external,
      Set<UUID> groups,
      boolean personalPlugins,
      boolean desktop,
      boolean limited,
      boolean governance,
      boolean authorMetadata) {
    public Reader(
        UUID tenant, UUID account, boolean external, Set<UUID> groups, boolean personalPlugins) {
      this(tenant, account, external, groups, personalPlugins, false, false, false, false);
    }

    Reader asDesktop() {
      return new Reader(
          tenant, account, external, groups, personalPlugins, true, limited, false, false);
    }

    Reader metadata() {
      return new Reader(
          tenant, account, external, groups, personalPlugins, desktop, limited, governance, true);
    }

    Reader forGovernance() {
      return new Reader(
          tenant, account, external, groups, personalPlugins, false, false, true, false);
    }
  }

  public Reader desktopTarget(UUID tenant, UUID account) {
    return target(tenant, account, READ, true);
  }

  Reader governance(AurigaPrincipal actor) {
    return administrator(actor, CatalogInstallAccess.MANAGE).forGovernance();
  }

  boolean reviewContent(AurigaPrincipal actor) {
    if (!actor.isAdminContext()
        || !actor.hasPermission("resource.versions.review")
            && !actor.hasPermission("resource.versions.publish")) return false;
    catalogAdministratorAny(actor, "resource.versions.review", "resource.versions.publish");
    return true;
  }

  Reader catalogMetadata(AurigaPrincipal actor) {
    if (actor.isAdminContext()
        && !trustedCloud(actor, null)
        && actor.hasPermission(CatalogInstallAccess.MANAGE)) {
      try {
        return governance(actor);
      } catch (AurigaException denied) {
        if (!denied.errorCode().equals(CommonErrors.FORBIDDEN)) throw denied;
      }
    }
    var r = catalogMember(actor);
    return r.desktop() && !r.external() ? r.metadata() : r;
  }

  // Only this catalog can use explicit desktop grants without the ordinary read role.
  Reader catalogMember(AurigaPrincipal actor) {
    if (actor == null || actor.type() != PrincipalType.DEVICE) return member(actor);
    var reader = marketViewer(actor);
    if (!reader.desktop()) throw new AurigaException(CommonErrors.FORBIDDEN);
    return reader;
  }

  Reader marketViewer(AurigaPrincipal principal) {
    if (!isDesktop(principal)) throw new AurigaException(CommonErrors.FORBIDDEN);
    var tenant = principal.tenantId();
    var account = UUID.fromString(principal.subject());
    var m = member(tenant, account);
    if (!m.getTenantId().equals(tenant.toString())
        || !m.getAccountId().equals(account.toString())
        || m.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
        || !Set.of(MemberType.MEMBER_TYPE_MEMBER, MemberType.MEMBER_TYPE_EXTERNAL)
            .contains(m.getMemberType())) throw new AurigaException(CommonErrors.FORBIDDEN);
    if (principal.hasPermission(READ)
        && devices.allowed(tenant, principal.subject(), principal.deviceId(), READ))
      return member(principal);
    if (m.getMemberType() == MemberType.MEMBER_TYPE_EXTERNAL) {
      var reader = desktopTarget(tenant, account);
      if (reader.limited()) return reader;
    }
    return new Reader(
        tenant, account, m.getMemberType() == MemberType.MEMBER_TYPE_EXTERNAL, Set.of(), false);
  }

  public Reader resolve(AurigaPrincipal principal) {
    return resolve(principal, READ);
  }

  public Reader writer(AurigaPrincipal principal) {
    if (principal == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    if (principal.type() != PrincipalType.USER
        || (principal.context() != auriga.common.security.TokenContext.PORTAL
            && principal.context() != auriga.common.security.TokenContext.ADMIN))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return resolve(principal, UPLOAD);
  }

  boolean isDesktop(AurigaPrincipal actor) {
    return actor != null
        && actor.type() == PrincipalType.DEVICE
        && actor.context() == auriga.common.security.TokenContext.DEVICE
        && actor.deviceId() != null
        && actor.tenantId().equals(TenantContext.require())
        && devices.desktopSessionActive(actor.tenantId(), actor.subject(), actor.deviceId());
  }

  void requireDesktop(AurigaPrincipal actor, UUID c) {
    if (!isDesktop(actor) || !c.toString().equals(actor.deviceId()))
      throw new AurigaException(CommonErrors.FORBIDDEN);
  }

  public Reader member(AurigaPrincipal principal) {
    if (principal == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    boolean device =
        principal.type() == PrincipalType.DEVICE
            && principal.context() == auriga.common.security.TokenContext.DEVICE
            && principal.deviceId() != null;
    boolean user =
        principal.type() == PrincipalType.USER
            && (principal.context() == auriga.common.security.TokenContext.PORTAL
                || principal.context() == auriga.common.security.TokenContext.ADMIN);
    if (!device && !user) throw new AurigaException(CommonErrors.FORBIDDEN);
    var reader = resolve(principal, READ);
    return device ? reader.asDesktop() : reader;
  }

  public Reader administrator(AurigaPrincipal principal, String permission) {
    if (principal == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    if (principal.type() != PrincipalType.USER
        || principal.context() != auriga.common.security.TokenContext.ADMIN)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return resolve(principal, permission);
  }

  public Reader catalogAdministrator(AurigaPrincipal principal, String permission) {
    if (principal != null && principal.type() == PrincipalType.DEVICE)
      return desktopAdministrator(principal, Set.of(permission));
    return administrator(principal, permission);
  }

  public Reader catalogAdministratorAny(AurigaPrincipal principal, String... permissions) {
    if (principal == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    if (principal.type() == PrincipalType.DEVICE)
      return desktopAdministrator(principal, Set.of(permissions));
    if (principal.type() != PrincipalType.USER
        || principal.context() != auriga.common.security.TokenContext.ADMIN)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    UUID tenant = principal.tenantId();
    if (!tenant.equals(TenantContext.require())) throw new AurigaException(CommonErrors.FORBIDDEN);
    UUID account;
    try {
      account = UUID.fromString(principal.subject());
    } catch (IllegalArgumentException e) {
      throw new AurigaException(CommonErrors.FORBIDDEN);
    }
    try {
      var member = member(tenant, account);
      var effective = inputs.permissions(tenant, account);
      if (!member.getTenantId().equals(tenant.toString())
          || !member.getAccountId().equals(account.toString())
          || member.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || effective.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || member.getMemberType() != effective.getMemberType())
        throw new AurigaException(CommonErrors.FORBIDDEN);
      var livePerms = Set.copyOf(effective.getPermissionsList());
      boolean allowed =
          java.util.Arrays.stream(permissions)
              .anyMatch(p -> principal.hasPermission(p) && livePerms.contains(p));
      if (!allowed) throw new AurigaException(CommonErrors.FORBIDDEN);
      return new Reader(
          tenant,
          account,
          member.getMemberType() == MemberType.MEMBER_TYPE_EXTERNAL,
          member.getGroupIdsList().stream()
              .map(UUID::fromString)
              .collect(Collectors.toUnmodifiableSet()),
          inputs.allowPersonalPlugins(tenant));
    } catch (AurigaException e) {
      if (e.errorCode().equals(CommonErrors.NOT_FOUND))
        throw new AurigaException(CommonErrors.FORBIDDEN);
      throw e;
    } catch (RuntimeException e) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  boolean isCatalogPublisher(AurigaPrincipal principal) {
    return hasCatalogAdminPermission(principal, "resource.versions.publish");
  }

  boolean hasCatalogAdminPermission(AurigaPrincipal principal, String... permissions) {
    if (principal == null) return false;
    try {
      catalogAdministratorAny(principal, permissions);
      return true;
    } catch (AurigaException e) {
      if (e.errorCode().equals(CommonErrors.FORBIDDEN)) return false;
      throw e;
    }
  }

  private Reader desktopAdministrator(AurigaPrincipal principal, Set<String> anyPermission) {
    var contributor = activeDesktopMember(principal);
    try {
      var permissions = inputs.permissions(contributor.tenant(), contributor.account());
      if (permissions.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || permissions.getMemberType() != MemberType.MEMBER_TYPE_MEMBER
          || anyPermission.stream().noneMatch(permissions.getPermissionsList()::contains))
        throw new AurigaException(CommonErrors.FORBIDDEN);
      return contributor;
    } catch (AurigaException e) {
      if (e.errorCode().equals(CommonErrors.NOT_FOUND))
        throw new AurigaException(CommonErrors.FORBIDDEN);
      throw e;
    } catch (RuntimeException e) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  public Reader memberWriter(AurigaPrincipal principal, String permission) {
    if (principal == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    if (principal.type() != PrincipalType.USER
        || (principal.context() != auriga.common.security.TokenContext.ADMIN
            && principal.context() != auriga.common.security.TokenContext.PORTAL))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return resolve(principal, permission);
  }

  Reader catalogWriter(
      AurigaPrincipal principal, String permission, java.time.Instant now, boolean stepUp) {
    if (principal != null && principal.type() == PrincipalType.DEVICE)
      return desktopContributor(principal);
    return memberWriter(principal, permission);
  }

  Reader desktopContributor(AurigaPrincipal principal) {
    return activeDesktopMember(principal).metadata();
  }

  // Reviewers and publishers must keep their normal catalog scope. Only submission operations
  // narrow a desktop member to the packages that they own.
  private Reader activeDesktopMember(AurigaPrincipal principal) {
    if (principal == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    UUID tenant = principal.tenantId();
    if (principal.type() != PrincipalType.DEVICE
        || principal.context() != auriga.common.security.TokenContext.DEVICE
        || !tenant.equals(TenantContext.require())
        || principal.deviceId() == null
        || !devices.desktopSessionActive(tenant, principal.subject(), principal.deviceId()))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    UUID account = UUID.fromString(principal.subject());
    try {
      var member = member(tenant, account);
      if (!member.getTenantId().equals(tenant.toString())
          || !member.getAccountId().equals(account.toString())
          || member.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || member.getMemberType() != MemberType.MEMBER_TYPE_MEMBER)
        throw new AurigaException(CommonErrors.FORBIDDEN);
      return new Reader(
          tenant,
          account,
          false,
          member.getGroupIdsList().stream()
              .map(UUID::fromString)
              .collect(Collectors.toUnmodifiableSet()),
          false);
    } catch (AurigaException e) {
      if (e.errorCode().equals(CommonErrors.NOT_FOUND))
        throw new AurigaException(CommonErrors.FORBIDDEN);
      throw e;
    } catch (RuntimeException e) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  public Reader owner(AurigaPrincipal principal) {
    var reader = administrator(principal, "resource.levels.admin");
    if (!member(reader.tenant(), reader.account()).getRoleKeysList().contains("owner"))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return reader;
  }

  public Reader target(UUID tenant, UUID account) {
    return target(tenant, account, READ);
  }

  public Reader target(UUID tenant, UUID account, String permission) {
    return target(tenant, account, permission, false);
  }

  private Reader target(UUID tenant, UUID account, String permission, boolean desktop) {
    try {
      var member = member(tenant, account);
      var permissions = inputs.permissions(tenant, account);
      if (!member.getTenantId().equals(tenant.toString())
          || !member.getAccountId().equals(account.toString())
          || member.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || permissions.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || (member.getMemberType() != MemberType.MEMBER_TYPE_MEMBER
              && member.getMemberType() != MemberType.MEMBER_TYPE_EXTERNAL)
          || member.getMemberType() != permissions.getMemberType())
        throw new AurigaException(CommonErrors.FORBIDDEN);
      boolean limited = !permissions.getPermissionsList().contains(permission);
      if (limited && (!desktop || member.getMemberType() != MemberType.MEMBER_TYPE_EXTERNAL)) {
        throw new AurigaException(CommonErrors.FORBIDDEN);
      }
      return new Reader(
          tenant,
          account,
          member.getMemberType() == MemberType.MEMBER_TYPE_EXTERNAL,
          member.getGroupIdsList().stream()
              .map(UUID::fromString)
              .collect(Collectors.toUnmodifiableSet()),
          inputs.allowPersonalPlugins(tenant),
          desktop,
          limited,
          false,
          false);
    } catch (AurigaException e) {
      throw e;
    } catch (RuntimeException e) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  // Used only to detect overlapping rules when content access is unavailable.
  Reader assignmentSubject(UUID tenant, UUID account) {
    var m = member(tenant, account);
    if (!m.getTenantId().equals(tenant.toString())
        || !m.getAccountId().equals(account.toString())
        || m.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
        || !Set.of(MemberType.MEMBER_TYPE_MEMBER, MemberType.MEMBER_TYPE_EXTERNAL)
            .contains(m.getMemberType())) throw new AurigaException(CommonErrors.NOT_FOUND);
    return new Reader(
        tenant,
        account,
        m.getMemberType() == MemberType.MEMBER_TYPE_EXTERNAL,
        m.getGroupIdsList().stream().map(UUID::fromString).collect(Collectors.toUnmodifiableSet()),
        false);
  }

  boolean overlapsGroup(UUID tenant, UUID group, UUID target, boolean otherGroup) {
    try {
      return inputs.overlapsGroup(tenant, group, target, otherGroup);
    } catch (RuntimeException e) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  public boolean groupExists(UUID tenant, UUID group) {
    return inputs.groupExists(tenant, group);
  }

  private Reader resolve(AurigaPrincipal principal, String permission) {
    if (principal == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    if (!principal.tenantId().equals(TenantContext.require())
        || !principal.hasPermission(permission)
        || (principal.type() != PrincipalType.USER && principal.type() != PrincipalType.DEVICE))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    UUID account;
    try {
      account = UUID.fromString(principal.subject());
    } catch (IllegalArgumentException e) {
      throw new AurigaException(CommonErrors.FORBIDDEN);
    }
    if (principal.type() == PrincipalType.DEVICE
        && (principal.context() != auriga.common.security.TokenContext.DEVICE
            || principal.deviceId() == null
            || !devices.allowed(
                principal.tenantId(), principal.subject(), principal.deviceId(), permission)))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    try {
      var member = member(principal.tenantId(), account);
      var permissions = inputs.permissions(principal.tenantId(), account);
      if (!member.getTenantId().equals(principal.tenantId().toString())
          || !member.getAccountId().equals(account.toString())
          || member.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || permissions.getStatus() != MemberStatus.MEMBER_STATUS_ACTIVE
          || !permissions.getPermissionsList().contains(permission)
          || (member.getMemberType() != MemberType.MEMBER_TYPE_MEMBER
              && member.getMemberType() != MemberType.MEMBER_TYPE_EXTERNAL)
          || member.getMemberType() != permissions.getMemberType())
        throw new AurigaException(CommonErrors.FORBIDDEN);
      return new Reader(
          principal.tenantId(),
          account,
          member.getMemberType() == MemberType.MEMBER_TYPE_EXTERNAL,
          member.getGroupIdsList().stream()
              .map(UUID::fromString)
              .collect(Collectors.toUnmodifiableSet()),
          inputs.allowPersonalPlugins(principal.tenantId()));
    } catch (AurigaException e) {
      if (e.errorCode().equals(CommonErrors.FORBIDDEN))
        throw new AurigaException(CommonErrors.FORBIDDEN);
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    } catch (RuntimeException e) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  private auriga.contracts.org.v1.Member member(UUID tenant, UUID account) {
    try {
      return inputs.member(tenant, account);
    } catch (AurigaException e) {
      if (e.errorCode().httpStatus() == 404) throw new AurigaException(CommonErrors.FORBIDDEN);
      throw e;
    }
  }
}
