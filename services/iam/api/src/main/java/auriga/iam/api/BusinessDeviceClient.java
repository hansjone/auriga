package auriga.iam.api;

import auriga.common.error.*;
import auriga.contracts.iam.v1.DeviceAccessServiceGrpc;
import io.grpc.ManagedChannel;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * In-process IAM in a combined server; otherwise a delegated call on the service's mTLS channel.
 */
public final class BusinessDeviceClient {
  private BusinessDeviceClient() {}

  @FunctionalInterface
  public interface Verify {
    boolean active(
        DeviceAccessServiceGrpc.DeviceAccessServiceBlockingStub iam,
        UUID tenant,
        String account,
        String device);
  }

  public static DeviceBusinessAccess route(
      Supplier<DeviceBusinessAccess> local, Supplier<ManagedChannel> channels, Verify verify) {
    return (tenant, account, device) -> {
      var authority = local.get();
      if (authority != null) {
        authority.require(tenant, account, device);
        return;
      }
      boolean active;
      try {
        var channel = channels.get();
        if (channel == null) throw new IllegalStateException("IAM channel is not configured");
        active =
            verify.active(
                DeviceAccessServiceGrpc.newBlockingStub(channel), tenant, account, device);
      } catch (RuntimeException unavailable) {
        throw new AurigaException(CommonErrors.UNAVAILABLE, null, null, unavailable);
      }
      if (!active) throw new AurigaException(CommonErrors.FORBIDDEN);
    };
  }
}
