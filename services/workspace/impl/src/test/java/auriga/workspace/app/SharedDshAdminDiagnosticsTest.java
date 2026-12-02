package auriga.workspace.app;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.persistence.TenantTransactionManager;
import auriga.workspace.persistence.WorkspaceStore;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;

class SharedDshAdminDiagnosticsTest {
  private final UUID tenant = UUID.randomUUID();
  private final UUID pool = UUID.randomUUID();
  private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
  private final WorkspaceStore store =
      spy(new WorkspaceStore(jdbc, mock(TenantTransactionManager.class)));
  private final SharedDshAdmin admin =
      new SharedDshAdmin(
          store, null, null, null, Clock.fixed(Instant.ofEpochSecond(100), ZoneOffset.UTC));

  SharedDshAdminDiagnosticsTest() {
    doAnswer(call -> call.<Supplier<?>>getArgument(0).get()).when(store).tx(any());
  }

  @Test
  void unknownMemoryRemainsAbsentForExpiredFutureAndOtherOwnerSamples() {
    when(jdbc.queryForList(contains("FROM shared_dsh_pool p"), eq(tenant)))
        .thenReturn(
            List.of(
                pool(true, 99, 110),
                pool(true, 99, 100),
                pool(true, 101, 120),
                pool(false, 99, 110)));
    var result = TenantContext.call(tenant, admin::capacityStatus);
    var pools = WorkspaceService.JSON.valueToTree(result.body()).path("pools");
    assertEquals(4, pools.size());
    assertEquals(0, pools.get(0).path("memory").path("usedBytes").asInt(-1));
    assertEquals(128, pools.get(0).path("memory").path("limitBytes").asInt(-1));
    assertEquals(4, pools.get(0).path("registered").asInt(-1));
    assertFalse(pools.get(0).has("accepting"));
    for (int index = 1; index < 4; index++) assertFalse(pools.get(index).has("memory"));
  }

  @Test
  void returnsLatestDurableImpactPerOperationWithoutConsultingTelemetry() {
    UUID first = UUID.randomUUID(), second = UUID.randomUUID();
    when(jdbc.queryForList(contains("kind='placement.guardian_impact'"), eq(tenant)))
        .thenReturn(
            List.of(
                impact(first, 60, "blocked", tenant),
                impact(first, 70, "stopped", tenant),
                impact(first, 61, "blocked", tenant),
                impact(second, 65, "blocked", tenant)));
    var result = TenantContext.call(tenant, admin::maintenanceImpacts);
    JsonNode impacts = WorkspaceService.JSON.valueToTree(result.body()).path("impacts");
    assertEquals(2, impacts.size());
    assertEquals("stopped", impacts.get(0).path("state").asText());
    assertEquals("blocked", impacts.get(1).path("state").asText());
    verify(jdbc, never()).queryForList(contains("shared_dsh_pool_memory"), any(UUID.class));
  }

  @Test
  void mixedTenantImpactFailsClosedInsteadOfExposingAffectedMembers() {
    when(jdbc.queryForList(contains("kind='placement.guardian_impact'"), eq(tenant)))
        .thenReturn(List.of(impact(UUID.randomUUID(), 65, "blocked", UUID.randomUUID())));
    var failure =
        assertThrows(
            AurigaException.class, () -> TenantContext.call(tenant, admin::maintenanceImpacts));
    assertEquals(CommonErrors.UNAVAILABLE, failure.errorCode());
  }

  private Map<String, Object> pool(boolean live, long observed, long until) {
    return Map.of(
        "id",
        UUID.randomUUID(),
        "mode",
        "shared",
        "state",
        "ready",
        "registered",
        4L,
        "active",
        1L,
        "sample_owner_live",
        live,
        "observed_at",
        observed,
        "valid_until",
        until,
        "used_bytes",
        0L,
        "limit_bytes",
        128L);
  }

  private Map<String, Object> impact(
      UUID operation, long observed, String state, UUID affectedTenant) {
    return Map.of(
        "payload",
        WorkspaceService.JSON.writeValueAsBytes(
            Map.of(
                "tenantId",
                tenant,
                "physicalInstanceId",
                pool,
                "operationId",
                operation,
                "observedAt",
                observed,
                "state",
                state,
                "affected",
                List.of(Map.of("tenantId", affectedTenant, "physicalInstanceId", pool)))));
  }
}
