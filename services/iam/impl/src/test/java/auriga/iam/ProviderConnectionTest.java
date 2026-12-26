package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import auriga.common.audit.*;
import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.security.RequiresPermission;
import java.net.SocketTimeoutException;
import java.time.Clock;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.node.ObjectNode;

class ProviderConnectionTest {
  @Test
  void testsOnlyStoredConfigAndAuditsSafeFailure() throws Exception {
    assertArrayEquals(
        new String[] {"iam.providers.write"},
        IamAdminController.class
            .getMethod("testProvider", String.class, String.class)
            .getAnnotation(RequiresPermission.class)
            .value());
    var tenant = UUID.randomUUID();
    TenantContext.run(
        tenant,
        () -> {
          var store = mock(IamStore.class);
          var registry = mock(ConnectorRegistry.class);
          var secrets = mock(Secrets.class);
          var audit = mock(AuditLogger.class);
          var id = UUID.randomUUID().toString();
          var row =
              Json.object(
                  "providerId", id, "connectorType", "remote-example", "config", "encrypted");
          var secret = Secrets.random();
          var config = Json.object("secret", secret);
          when(store.tx(any())).thenAnswer(i -> ((Supplier<?>) i.getArgument(0)).get());
          when(store.get("idp_provider", id, false)).thenReturn(row);
          when(secrets.decrypt("encrypted", "provider:" + tenant + ":" + id))
              .thenReturn(config.toString());
          var remote = mock(RemoteConnector.class);
          when(registry.get("remote-example")).thenReturn(remote);
          when(remote.descriptor())
              .thenReturn(Json.object("configSchema", Json.object("type", "object")));
          doThrow(new IllegalStateException(secret)).when(remote).validateConfig(config);
          var providers =
              new ProviderManager(
                  store, registry, secrets, audit, Clock.systemUTC(), "https://portal.example.com");
          var controller = new IamAdminController(providers, registry, store);
          assertThrows(AurigaException.class, () -> controller.testProvider(id, "stale"));
          verifyNoInteractions(remote, secrets);
          assertEquals(
              ProviderConnection.failure("iam.connector_unavailable"),
              controller.testProvider(id, UacProviderService.etag(row)));
          verify(remote).validateConfig(config);
          var capture = ArgumentCaptor.forClass(AuditEntry.class);
          verify(audit).record(capture.capture());
          assertEquals("iam.connector_unavailable", capture.getValue().errorCode());
          assertFalse(capture.getValue().toString().contains(secret));
          verify(store, never()).save(anyString(), any());
          when(store.get("idp_provider", id, false))
              .thenReturn(row, row.deepCopy().put("config", "changed"));
          assertThrows(AurigaException.class, () -> controller.testProvider(id, null));
        });
  }

  @Test
  void distinguishTimeoutFromInvalidConfigurationAndNeverReturnRawDetails() throws Exception {
    var connector = mock(OidcConnector.class);
    when(connector.descriptor()).thenReturn(new OidcConnector().descriptor());
    var secret = Secrets.random();
    var config =
        Json.object("issuer", "https://example.org", "clientId", "client", "clientSecret", secret);
    doThrow(new SocketTimeoutException(secret)).when(connector).testConnection(config);
    ObjectNode result = ProviderConnection.check(connector, config);
    assertEquals(ProviderConnection.failure("iam.connector_timeout"), result);
    new ContractSchemas()
        .validate("identity/connector.schema.json#/$defs/ValidateConfigResult", result);
    assertEquals(
        ProviderConnection.failure("iam.invalid_config"),
        ProviderConnection.check(connector, Json.object()));
    assertEquals(
        ProviderConnection.failure("iam.invalid_config"),
        ProviderConnection.check(
            new OidcConnector(), config.deepCopy().put("issuer", "http://127.0.0.1")));
  }
}
