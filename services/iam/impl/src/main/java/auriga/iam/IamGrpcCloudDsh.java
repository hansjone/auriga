package auriga.iam;

import auriga.common.security.AuthenticatedOnly;
import auriga.contracts.workspace.v1.*;
import auriga.workspace.api.CloudDshGrants;
import io.grpc.stub.StreamObserver;

/** Only the authenticated Edge may request an authorization decision or a task identity. */
public class IamGrpcCloudDsh extends CloudDshServiceGrpc.CloudDshServiceImplBase {
  private final CloudDshAuthorization auth;
  private final CloudDshGrants grants;

  public IamGrpcCloudDsh(CloudDshAuthorization auth, CloudDshGrants grants) {
    this.auth = auth;
    this.grants = grants;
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
    var grant = auth.check(request, grants);
    observer.onNext(CheckAccessResponse.newBuilder().setGrant(grant).build());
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
}
