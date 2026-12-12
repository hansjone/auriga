package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.security.*;
import auriga.contracts.iam.v1.*;
import com.google.protobuf.Timestamp;
import io.grpc.stub.StreamObserver;

/** Separate exact-caller ACLs; deliberately does not widen edge's SessionService. */
public class IamGrpcDevices extends DeviceAccessServiceGrpc.DeviceAccessServiceImplBase {
  private final DeviceAccessAuthority authority;

  @org.springframework.beans.factory.annotation.Autowired(required = false)
  private SystemNetwork systems;

  private final DeviceAiAccessAuthority aiAuthority;
  private StandardDevices standard;

  @org.springframework.beans.factory.annotation.Autowired(required = false)
  IamGrpcDevices standardDevices(StandardDevices value) {
    standard = value;
    authority.standardDevices(value);
    return this;
  }

  public IamGrpcDevices(DeviceAccessAuthority authority) {
    this(authority, null);
  }

  public IamGrpcDevices(DeviceAccessAuthority authority, DeviceAiAccessAuthority aiAuthority) {
    this.authority = authority;
    this.aiAuthority = aiAuthority;
  }

  private static void caller(String subject) {
    var principal =
        AuthorizationRules.currentPrincipal()
            .orElseThrow(() -> new AurigaException(CommonErrors.UNAUTHENTICATED));
    if (!principal.isInternalService()
        || !principal.subject().equals(subject)
        || !TenantContext.PLATFORM_TENANT.equals(principal.tenantId())
        || TenantContext.current().filter(t -> !TenantContext.PLATFORM_TENANT.equals(t)).isEmpty())
      throw new AurigaException(CommonErrors.FORBIDDEN);
  }

  @Override
  @AuthenticatedOnly
  public void verifyStandardDeviceAiAccess(
      VerifyStandardDeviceAiAccessRequest request,
      StreamObserver<VerifyStandardDeviceAiAccessResponse> observer) {
    caller("svc:ai-gateway");
    if (!StandardDevices.AI.contains(request.getPermission()))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    if (standard == null) throw new AurigaException(CommonErrors.UNAVAILABLE);
    try {
      var identity =
          standard.access(request.getAccessToken(), "auriga.ai-gateway", request.getPermission());
      var response = VerifyStandardDeviceAiAccessResponse.newBuilder();
      if (identity != null)
        response
            .setActive(true)
            .setTenantId(identity.tenant())
            .setAccountId(identity.account())
            .setDeviceId(identity.device())
            .setExpiresAt(timestamp(identity));
      observer.onNext(response.build());
      observer.onCompleted();
    } catch (AurigaException failure) {
      throw failure;
    } catch (RuntimeException unavailable) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  @Override
  @AuthenticatedOnly
  public void verifyDeviceAccess(
      VerifyDeviceAccessRequest request, StreamObserver<VerifyDeviceAccessResponse> observer) {
    caller("svc:ai-gateway");
    try {
      var identity = authority.access(request.getAccessToken());
      if (identity == null && request.getNetworkSubmit() && systems != null) {
        var lease = systems.access(request.getAccessToken(), true);
        if (lease != null && lease.bootstrap().isEmpty()) identity = lease.transport();
      }
      var response = VerifyDeviceAccessResponse.newBuilder();
      if (identity != null)
        response
            .setActive(true)
            .setTenantId(identity.tenant())
            .setAccountId(identity.account())
            .setDeviceId(identity.device())
            .setExpiresAt(timestamp(identity));
      observer.onNext(response.build());
      observer.onCompleted();
    } catch (AurigaException e) {
      throw e;
    } catch (RuntimeException unavailable) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  @Override
  @AuthenticatedOnly
  public void verifyDeviceAiAccess(
      VerifyDeviceAiAccessRequest request, StreamObserver<VerifyDeviceAiAccessResponse> observer) {
    caller("svc:ai-gateway");
    try {
      if (aiAuthority == null) throw new AurigaException(CommonErrors.UNAVAILABLE);
      var identity = aiAuthority.access(request.getAccessToken());
      var response = VerifyDeviceAiAccessResponse.newBuilder();
      if (identity != null)
        response
            .setActive(true)
            .setTenantId(identity.tenant())
            .setAccountId(identity.account())
            .setDeviceId(identity.device())
            .setExpiresAt(timestamp(identity));
      observer.onNext(response.build());
      observer.onCompleted();
    } catch (AurigaException e) {
      throw e;
    } catch (RuntimeException unavailable) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  @Override
  @AuthenticatedOnly
  public void verifyDeviceCredential(
      VerifyDeviceCredentialRequest request,
      StreamObserver<VerifyDeviceCredentialResponse> observer) {
    caller("svc:collab");
    try {
      var identity =
          authority.credential(
              request.getTenantId(), request.getAccountId(), request.getDeviceId());
      var response = VerifyDeviceCredentialResponse.newBuilder();
      if (identity != null)
        response
            .setActive(true)
            .setTenantId(identity.tenant())
            .setAccountId(identity.account())
            .setDeviceId(identity.device())
            .setExpiresAt(timestamp(identity));
      observer.onNext(response.build());
      observer.onCompleted();
    } catch (AurigaException e) {
      throw e;
    } catch (RuntimeException unavailable) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  @Override
  @AuthenticatedOnly
  public void verifyWorkspaceDevice(
      VerifyWorkspaceDeviceRequest request,
      StreamObserver<VerifyWorkspaceDeviceResponse> observer) {
    caller("svc:workspace");
    var identity =
        authority.businessCredential(
            request.getTenantId(), request.getAccountId(), request.getDeviceId());
    observer.onNext(VerifyWorkspaceDeviceResponse.newBuilder().setActive(identity != null).build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void verifyOrgDevice(
      VerifyOrgDeviceRequest request, StreamObserver<VerifyOrgDeviceResponse> observer) {
    caller("svc:org");
    var identity =
        authority.businessCredential(
            request.getTenantId(), request.getAccountId(), request.getDeviceId());
    observer.onNext(VerifyOrgDeviceResponse.newBuilder().setActive(identity != null).build());
    observer.onCompleted();
  }

  private static Timestamp timestamp(DeviceAccessAuthority.Identity identity) {
    return Timestamp.newBuilder()
        .setSeconds(identity.expiresAt().getEpochSecond())
        .setNanos(identity.expiresAt().getNano())
        .build();
  }
}
