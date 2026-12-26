package auriga.iam;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.iam.api.IdentityConnector;
import java.net.SocketTimeoutException;
import java.util.List;
import java.util.concurrent.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Only saved endpoints of known network connectors can be checked. No login flow is started. */
final class ProviderConnection {
  private static final Semaphore SLOTS = new Semaphore(4);

  static ObjectNode check(IdentityConnector connector, JsonNode config) {
    // Bound both elapsed time and outstanding calls, including any DNS resolution that ignores
    // interruption.
    if (!SLOTS.tryAcquire()) return failure("iam.rate_limited");
    var task = new FutureTask<>(() -> probe(connector, config));
    Thread.startVirtualThread(
        () -> {
          try {
            task.run();
          } finally {
            SLOTS.release();
          }
        });
    try {
      return task.get(12, TimeUnit.SECONDS);
    } catch (TimeoutException e) {
      return failure("iam.connector_timeout");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return failure("iam.connector_unavailable");
    } catch (ExecutionException e) {
      return failure("iam.connector_unavailable");
    } finally {
      task.cancel(true);
    }
  }

  private static ObjectNode probe(IdentityConnector connector, JsonNode config) {
    try {
      new ContractSchemas().config(connector.descriptor().path("configSchema"), config);
      if (connector instanceof OidcConnector oidc) oidc.testConnection(config);
      else if (connector instanceof RemoteConnector remote) remote.validateConfig(config);
      else return failure("iam.unsupported_capability");
      return Json.object("ok", true);
    } catch (SocketTimeoutException e) {
      return failure("iam.connector_timeout");
    } catch (AurigaException e) {
      return failure(
          e.errorCode().equals(CommonErrors.VALIDATION_FAILED)
              ? "iam.invalid_config"
              : "iam.connector_unavailable");
    } catch (java.io.IOException | RuntimeException e) {
      return failure(
          e.getCause() instanceof TimeoutException
              ? "iam.connector_timeout"
              : "iam.connector_unavailable");
    }
  }

  static ObjectNode failure(String code) {
    return Json.object("ok", false, "problems", List.of(Json.object("path", "", "code", code)));
  }

  private ProviderConnection() {}
}
