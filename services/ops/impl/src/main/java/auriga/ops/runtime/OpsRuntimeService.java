package auriga.ops.runtime;

import static auriga.common.error.CommonErrors.*;

import auriga.common.error.AurigaException;
import auriga.common.security.AurigaPrincipal;
import java.time.*;
import java.util.UUID;
import tools.jackson.databind.node.*;

public final class OpsRuntimeService {
  public final OpsRuntimeStore store;
  public final Clock clock;
  private final UUID tenant;

  @FunctionalInterface
  public interface InventoryAccess {
    boolean canRead(UUID tenant, UUID account);
  }

  private final InventoryAccess access;

  public OpsRuntimeService(
      OpsRuntimeStore store, UUID tenant, Clock clock, InventoryAccess access) {
    this.store = store;
    this.tenant = tenant;
    this.clock = clock;
    this.access = access;
    store.change(
        state -> {
          String installed = state.path("tenantId").asString();
          if (!installed.isEmpty() && !tenant.toString().equals(installed))
            throw new IllegalStateException("Operations installation tenant mismatch");
          state.put("tenantId", tenant.toString());
          return null;
        });
  }

  public void installation(AurigaPrincipal actor) {
    if (!actor.isAdminContext() || !tenant.equals(actor.tenantId()))
      throw new AurigaException(FORBIDDEN);
  }

  public ObjectNode status(AurigaPrincipal actor) {
    installation(actor);
    UUID account;
    try {
      account = UUID.fromString(actor.subject());
    } catch (IllegalArgumentException invalid) {
      throw new AurigaException(FORBIDDEN);
    }
    if (!account.toString().equals(actor.subject())
        || !actor.permissions().contains("ops.inventory.read")
        || !access.canRead(tenant, account)) throw new AurigaException(FORBIDDEN);
    ObjectNode state = store.read();
    ObjectNode response = OpsRuntimeStore.JSON.createObjectNode();
    response.set("inventory", state.get("inventory"));
    return response;
  }

  public void requireWorker(ObjectNode state) {
    try {
      Instant seen = Instant.parse(state.path("inventory").path("reportedAt").asString());
      if (seen.isBefore(clock.instant().minusSeconds(180))
          || seen.isAfter(clock.instant().plusSeconds(30))) throw new AurigaException(UNAVAILABLE);
    } catch (java.time.format.DateTimeParseException e) {
      throw new AurigaException(UNAVAILABLE);
    }
  }

  public static void validKey(String key) {
    if (key == null || !key.matches("[A-Za-z0-9_-]{16,100}"))
      throw new AurigaException(VALIDATION_FAILED);
  }
}
