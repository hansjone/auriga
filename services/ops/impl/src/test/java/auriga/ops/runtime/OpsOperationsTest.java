package auriga.ops.runtime;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.error.AurigaException;
import auriga.common.security.*;
import auriga.ops.backup.*;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

class OpsOperationsTest {
  @TempDir Path directory;
  final UUID tenant = UUID.randomUUID();
  final MutableClock clock = new MutableClock();
  OpsRuntimeStore store;
  OpsRuntimeService operations;
  OpsBackupService backups;
  AurigaPrincipal admin;

  @BeforeEach
  void setup() throws Exception {
    store = new OpsRuntimeStore(directory);
    operations = new OpsRuntimeService(store, tenant, clock, (tid, account) -> true);
    backups = new OpsBackupService(operations);
    admin =
        principal(
            tenant,
            "00000000-0000-0000-0000-000000000002",
            "session-one",
            TokenContext.ADMIN,
            Set.of("ops.inventory.read"),
            clock.instant());
    store.change(
        s -> {
          var inventory = OpsRuntimeStore.JSON.createObjectNode();
          inventory.put("reportedAt", clock.instant().toString());
          inventory.putArray("items");
          s.set("inventory", inventory);
          return null;
        });
  }

  @Test
  void retentionMustCoverIntervalAndManualCapacityMatchesWorker() {
    assertThrows(AurigaException.class, () -> backups.configure(admin, true, 720, 0, 7, 29, 1024));
    assertThrows(AurigaException.class, () -> backups.configure(admin, false, 25, 0, 7, 1, 1024));
    assertThrows(
        AurigaException.class, () -> backups.configure(admin, true, 24, 0, 7, 30, 1024, 0));
    assertThrows(
        AurigaException.class, () -> backups.configure(admin, true, 24, 0, 7, 30, 1024, 8));
    assertEquals(1, backups.configure(admin, true, 720, 0, 7, 30, 1024).path("revision").asInt());
    store.change(
        s -> {
          for (int i = 0; i < 1000; i++) s.withArray("backups").addObject().put("status", "failed");
          return null;
        });
    assertThrows(AurigaException.class, () -> backups.trigger(admin, "capacity-request-001"));
  }

  @Test
  void deletionRevokesTicketsAndDownloadAuditRecordsOutcome() throws Exception {
    UUID first = complete();
    UUID second = complete();
    String token = backups.ticket(admin, first).path("token").asString();
    assertThrows(AurigaException.class, () -> backups.download(admin, second, token));
    try (var input = backups.download(admin, first, token)) {
      input.readAllBytes();
    }
    var audit = backups.status(admin).path("audit");
    assertEquals("completed", audit.get(audit.size() - 1).path("result").asString());
    assertEquals(5, audit.get(audit.size() - 1).path("bytes").asLong());
    String blocked = backups.ticket(admin, first).path("token").asString();
    backups.delete(admin, first);
    assertThrows(AurigaException.class, () -> backups.download(admin, first, blocked));
    assertThrows(AurigaException.class, () -> backups.configure(admin, true, 24, 0, 0, 30, 1024));
    assertThrows(AurigaException.class, () -> backups.configure(admin, true, 24, 0, 7, 0, 1024));
    assertThrows(AurigaException.class, () -> backups.configure(admin, true, 24, 0, 7, 30, 63));
  }

  @Test
  void installationCannotBeReboundToAnotherTenant() {
    assertThrows(
        IllegalStateException.class,
        () -> new OpsRuntimeService(store, UUID.randomUUID(), clock, (tid, account) -> false));
  }

  @Test
  void failedDownloadConsumesAuthorization() throws Exception {
    UUID id = complete();
    String token = backups.ticket(admin, id).path("token").asString();
    Files.delete(directory.resolve("backups").resolve(id + ".dump"));
    assertThrows(AurigaException.class, () -> backups.download(admin, id, token));
    Files.writeString(directory.resolve("backups").resolve(id + ".dump"), "PGDMP");
    assertThrows(AurigaException.class, () -> backups.download(admin, id, token));
  }

  @Test
  void exposesOnlyObservedInventoryAfterRestart() throws Exception {
    var restarted =
        new OpsRuntimeService(
            new OpsRuntimeStore(directory), tenant, clock, (tid, account) -> true);
    var status = restarted.status(admin);
    assertEquals(1, status.size());
    assertEquals(
        clock.instant().toString(), status.path("inventory").path("reportedAt").asString());
  }

  @Test
  void rejectsWrongTenantAndNonAdmin() {
    assertThrows(
        AurigaException.class,
        () ->
            operations.status(
                principal(
                    UUID.randomUUID(),
                    "00000000-0000-0000-0000-000000000002",
                    "session-one",
                    TokenContext.ADMIN,
                    Set.of(),
                    clock.instant())));
    assertThrows(
        AurigaException.class,
        () ->
            backups.status(
                principal(
                    tenant,
                    "00000000-0000-0000-0000-000000000002",
                    "session-one",
                    TokenContext.PORTAL,
                    Set.of(),
                    clock.instant())));
  }

  @Test
  void rejectsStaleWorkerAndInvalidScheduleOrRevision() {
    clock.time = clock.time.plusSeconds(181);
    assertThrows(AurigaException.class, () -> backups.trigger(admin, "request-key-00001"));
    for (int interval : new int[] {0, 721})
      assertThrows(AurigaException.class, () -> backups.configure(admin, true, interval, 0));
    assertEquals(1, backups.configure(admin, true, 1, 0).path("revision").asInt());
    assertThrows(AurigaException.class, () -> backups.configure(admin, true, 24, 0));
  }

  @Test
  void backupTriggerIsDurableAndDeduplicated() {
    var request = backups.trigger(admin, "request-key-00001");
    assertEquals(request, backups.trigger(admin, "request-key-00001"));
    assertThrows(AurigaException.class, () -> backups.trigger(admin, "request-key-00002"));
  }

  @Test
  void ticketIsSessionBoundExpiresAndIsConsumedExactlyOnce() throws Exception {
    UUID id = complete();
    String token = backups.ticket(admin, id).path("token").asString();
    assertFalse(Files.readString(directory.resolve("state.json")).contains(token));
    assertThrows(
        AurigaException.class,
        () ->
            backups.download(
                principal(
                    tenant,
                    "00000000-0000-0000-0000-000000000002",
                    "another-session",
                    TokenContext.ADMIN,
                    Set.of(),
                    clock.instant()),
                id,
                token));
    assertThrows(
        AurigaException.class,
        () ->
            backups.download(
                principal(
                    tenant, "bob", "session-one", TokenContext.ADMIN, Set.of(), clock.instant()),
                id,
                token));
    try (var stream = backups.download(admin, id, token)) {
      assertEquals(
          "PGDMP", new String(stream.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
    }
    assertThrows(AurigaException.class, () -> backups.download(admin, id, token));
    String expired = backups.ticket(admin, id).path("token").asString();
    clock.time = clock.time.plusSeconds(61);
    assertThrows(AurigaException.class, () -> backups.download(admin, id, expired));
  }

  @Test
  void ticketOnlyAllowsSuccessfulBackup() {
    assertThrows(AurigaException.class, () -> backups.ticket(admin, UUID.randomUUID()));
  }

  @Test
  void controllerRequiresPermissionAdminAndRecentVerification() throws Exception {
    var method = OpsBackupController.class.getMethod("ticket", UUID.class, String.class);
    var rules = AuthorizationRules.of(method, OpsBackupController.class);
    assertThrows(AurigaException.class, () -> rules.check(admin, clock));
    var stale =
        principal(
            tenant,
            "00000000-0000-0000-0000-000000000002",
            "session-one",
            TokenContext.ADMIN,
            Set.of("ops.backups.download"),
            clock.instant().minusSeconds(601));
    rules.check(stale, clock);
    rules.check(
        principal(
            tenant,
            "00000000-0000-0000-0000-000000000002",
            "session-one",
            TokenContext.ADMIN,
            Set.of("ops.backups.download"),
            clock.instant()),
        clock);
  }

  private UUID complete() throws Exception {
    UUID id = UUID.randomUUID();
    Files.createDirectories(directory.resolve("backups"));
    Files.writeString(directory.resolve("backups").resolve(id + ".dump"), "PGDMP");
    store.change(
        s -> {
          s.withArray("backups")
              .addObject()
              .put("id", id.toString())
              .put("status", "succeeded")
              .put("createdAt", clock.instant().toString());
          return null;
        });
    return id;
  }

  static AurigaPrincipal principal(
      UUID tenant,
      String subject,
      String session,
      TokenContext context,
      Set<String> permissions,
      Instant stepup) {
    return new AurigaPrincipal(
        subject,
        tenant,
        PrincipalType.USER,
        context,
        session,
        null,
        "member",
        List.of("owner"),
        permissions,
        stepup,
        stepup,
        "test");
  }

  static final class MutableClock extends Clock {
    Instant time = Instant.parse("2026-11-11T00:00:00Z");

    public java.time.ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    public Clock withZone(java.time.ZoneId zone) {
      return this;
    }

    public Instant instant() {
      return time;
    }
  }
}
