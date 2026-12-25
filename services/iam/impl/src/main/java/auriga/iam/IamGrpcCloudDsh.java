package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.security.AuthenticatedOnly;
import auriga.contracts.workspace.v1.*;
import auriga.workspace.api.CloudDshGrants;
import com.google.protobuf.ByteString;
import io.grpc.stub.StreamObserver;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Only the authenticated Edge may request an authorization decision or a task identity. */
public class IamGrpcCloudDsh extends CloudDshServiceGrpc.CloudDshServiceImplBase {
  private final CloudDshAuthorization auth;
  private final CloudDshGrants grants;
  private final IamNetworkAuthority networkAuthority;
  private final IamNetworkClient networkClient;
  private final IamDeviceNetworkInstallation networkInstallation;
  private final TokenService tokenService;

  public IamGrpcCloudDsh(CloudDshAuthorization auth, CloudDshGrants grants) {
    this(auth, grants, null, null, null, null);
  }

  public IamGrpcCloudDsh(
      CloudDshAuthorization auth,
      CloudDshGrants grants,
      IamNetworkAuthority networkAuthority,
      IamNetworkClient networkClient,
      TokenService tokenService,
      org.springframework.core.env.Environment environment) {
    this.auth = auth;
    this.grants = grants;
    this.networkAuthority = networkAuthority;
    this.networkClient = networkClient;
    this.tokenService = tokenService;
    this.networkInstallation =
        environment == null ? null : new IamDeviceNetworkInstallation(environment);
  }

  @Override
  @AuthenticatedOnly
  public void listAccess(ListAccessRequest request, StreamObserver<ListAccessResponse> observer) {
    var actor = request.getActor();
    observer.onNext(
        ListAccessResponse.newBuilder()
            .addAllGrants(auth.read(actor, () -> grants.list(actor)))
            .build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void checkAccess(
      CheckAccessRequest request, StreamObserver<CheckAccessResponse> observer) {
    observer.onNext(auth.checkedAccess(request, grants));
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void setAccess(SetAccessRequest request, StreamObserver<SetAccessResponse> observer) {
    observer.onNext(SetAccessResponse.newBuilder().setGrant(auth.set(request, grants)).build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void renameAgent(
      RenameAgentRequest request, StreamObserver<RenameAgentResponse> observer) {
    observer.onNext(auth.rename(request, grants));
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void setSharing(SetSharingRequest request, StreamObserver<SetSharingResponse> observer) {
    observer.onNext(
        SetSharingResponse.newBuilder().setGrant(auth.setSharing(request, grants)).build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void taskIdentity(
      TaskIdentityRequest request, StreamObserver<TaskIdentityResponse> observer) {
    observer.onNext(auth.taskIdentity(request, grants));
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void readCloudNetworkConfig(
      ReadCloudNetworkConfigRequest request,
      StreamObserver<ReadCloudNetworkConfigResponse> observer) {
    if (networkAuthority == null || networkInstallation == null)
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    String cloudDeviceId = requireCanonicalUuid(request.getCloudDeviceId());
    auth.authorizeNetwork(request.getActor(), request.getTarget(), request.getRevision(), grants);
    var scope = networkAuthority.cloudConfigurationScope(cloudDeviceId);
    var config = networkInstallation.read(scope);
    observer.onNext(
        ReadCloudNetworkConfigResponse.newBuilder()
            .setNetworkConfigJson(
                ByteString.copyFrom(config.toString().getBytes(StandardCharsets.UTF_8)))
            .build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void registerCloudNetworkNode(
      RegisterCloudNetworkNodeRequest request,
      StreamObserver<RegisterCloudNetworkNodeResponse> observer) {
    if (networkAuthority == null) throw new AurigaException(CommonErrors.UNAVAILABLE);
    String cloudDeviceId = requireCanonicalUuid(request.getCloudDeviceId());
    var grant =
        auth.authorizeNetwork(
            request.getActor(), request.getTarget(), request.getRevision(), grants);
    var outcome =
        networkAuthority.registerCloudNode(grant.accountId(), cloudDeviceId, grant.expiresAt());
    var identity = outcome.identity();
    var response =
        RegisterCloudNetworkNodeResponse.newBuilder()
            .setRealm(identity.realm())
            .setNode(identity.node())
            .setSystemAddress(identity.systemAddress())
            .setCreated(outcome.created());
    if (networkInstallation != null) {
      try {
        var config =
            networkInstallation.read(
                new IamNetworkAuthority.DeviceNetworkScope(
                    TenantContext.require().toString(), cloudDeviceId, identity.realm()));
        response.setNetworkConfigJson(
            ByteString.copyFrom(config.toString().getBytes(StandardCharsets.UTF_8)));
      } catch (AurigaException missing) {
        if (!CommonErrors.NOT_FOUND.equals(missing.errorCode())) throw missing;
      }
    }
    observer.onNext(response.build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void prepareCloudNetworkTicket(
      PrepareCloudNetworkTicketRequest request,
      StreamObserver<PrepareCloudNetworkTicketResponse> observer) {
    if (networkAuthority == null || networkClient == null || networkClient.audience() == null)
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    String cloudDeviceId = requireCanonicalUuid(request.getCloudDeviceId());
    if (!IamNetworkAuthority.validNumber(request.getNode(), false))
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    var grant =
        auth.authorizeNetwork(
            request.getActor(), request.getTarget(), request.getRevision(), grants);
    var ticket =
        networkAuthority.prepareCloudTicket(
            grant.accountId(),
            cloudDeviceId,
            request.getNode(),
            networkClient.audience(),
            grant.expiresAt());
    observer.onNext(
        PrepareCloudNetworkTicketResponse.newBuilder()
            .setTicket(ticket.ticket())
            .setRealm(ticket.identity().realm())
            .setNode(ticket.identity().node())
            .setAudience(ticket.serverAudience())
            .setExpiresAt(SessionManager.timestamp(ticket.expiresAt().toString()))
            .setConnectionExpiresAt(
                SessionManager.timestamp(ticket.connectionExpiresAt().toString()))
            .build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void issueCloudNetworkSubmitToken(
      IssueCloudNetworkSubmitTokenRequest request,
      StreamObserver<IssueCloudNetworkSubmitTokenResponse> observer) {
    if (networkAuthority == null || tokenService == null)
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    String cloudDeviceId = requireCanonicalUuid(request.getCloudDeviceId());
    var grant =
        auth.authorizeNetwork(
            request.getActor(), request.getTarget(), request.getRevision(), grants);
    var issued =
        networkAuthority.issueCloudSubmitToken(
            grant.accountId(), cloudDeviceId, grant.expiresAt(), tokenService);
    observer.onNext(
        IssueCloudNetworkSubmitTokenResponse.newBuilder()
            .setAccessToken(issued.accessToken())
            .setExpiresAt(SessionManager.timestamp(issued.expiresAt().toString()))
            .build());
    observer.onCompleted();
  }

  @Override
  @AuthenticatedOnly
  public void issueCloudModelToken(
      IssueCloudModelTokenRequest request, StreamObserver<IssueCloudModelTokenResponse> observer) {
    if (networkAuthority == null || tokenService == null)
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    var issued = auth.issueModelToken(request, grants, networkAuthority, tokenService);
    observer.onNext(
        IssueCloudModelTokenResponse.newBuilder()
            .setAccessToken(issued.accessToken())
            .setExpiresAt(SessionManager.timestamp(issued.expiresAt().toString()))
            .build());
    observer.onCompleted();
  }

  private static String requireCanonicalUuid(String value) {
    try {
      if (value != null && UUID.fromString(value).toString().equals(value)) return value;
    } catch (IllegalArgumentException invalid) {
      // Fall through to validation error.
    }
    throw new AurigaException(CommonErrors.VALIDATION_FAILED);
  }
}
