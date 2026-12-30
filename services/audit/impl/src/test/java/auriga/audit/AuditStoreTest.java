package auriga.audit;

import static org.assertj.core.api.Assertions.*;

import auriga.common.context.*;
import auriga.common.events.*;
import auriga.common.security.*;
import auriga.testsupport.PostgresExtension;
import java.time.*;
import java.util.*;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import tools.jackson.databind.json.JsonMapper;

@ExtendWith(PostgresExtension.class)
class AuditStoreTest {
  @Test
  void filtersPagesRedactsAndAudits(DataSource ds) {
    ds = PostgresExtension.serviceRole(AuditStoreTest.class, "audit_owner", "audit").dataSource();
    var store = new AuditStore(ds);
    var mapper = JsonMapper.builder().build();
    var tenant = UUID.randomUUID();
    var now = Instant.parse("2026-11-01T00:00:00Z");
    for (int i = 0; i < 3; i++)
      store.accept(
          new ReceivedEvent(
              UUID.randomUUID(),
              "audit.recorded",
              "auriga/org",
              null,
              now.plusSeconds(i),
              tenant,
              "1",
              null,
              mapper.readTree(
                  "{\"actor\":{\"type\":\"user\",\"id\":\"alice\"},\"action\":\"org.member.update\",\"result\":\"success\",\"details\":{\"password\":\"hidden\",\"nested\":{\"token\":\"hidden\"}}}")));
    assertThat(
            new org.springframework.jdbc.core.JdbcTemplate(ds)
                .queryForObject("SELECT count(*) FROM audit.event", Long.class))
        .isZero();
    var principal =
        new AurigaPrincipal(
            "filter_admin",
            tenant,
            PrincipalType.USER,
            TokenContext.ADMIN,
            null,
            null,
            null,
            List.of(),
            Set.of("audit.events.read"),
            now,
            null,
            "jti");
    RequestContext.start("req", null)
        .withPrincipal(principal)
        .run(
            () -> {
              var page =
                  store.query(
                      null, null, "alice", "org.member.update", "success", "", null, 2, false);
              assertThat(page.items()).hasSize(2);
              assertThat(page.total()).isEqualTo(3);
              assertThat(page.nextCursor()).isNotNull();
              assertThat(page.items().toString()).doesNotContain("hidden");
              var last =
                  store.query(
                      null,
                      null,
                      "alice",
                      "org.member.update",
                      "success",
                      "",
                      page.nextCursor(),
                      2,
                      false);
              assertThat(last.items()).hasSize(1);
              assertThat(last.total()).isEqualTo(3);
              assertThat(
                      store
                          .query(
                              null,
                              null,
                              "filter_admin",
                              "audit.events.query",
                              "",
                              "",
                              null,
                              10,
                              false)
                          .items())
                  .hasSize(2);
              assertThat(
                      store
                          .query(
                              now.plusSeconds(1),
                              now.plusSeconds(2),
                              "alice",
                              "",
                              "success",
                              "member",
                              null,
                              10,
                              false)
                          .items())
                  .hasSize(1);
              assertThat(
                      store
                          .query(
                              null,
                              null,
                              "alice",
                              "org.member.update",
                              "denied",
                              "",
                              null,
                              2,
                              false)
                          .total())
                  .isZero();
              assertThatThrownBy(
                      () -> store.query(now, now.minusSeconds(1), "", "", "", "", null, 1, false))
                  .isInstanceOf(IllegalArgumentException.class);
            });
  }

  @Test
  void deduplicatesAndRejectsOversizedExport(DataSource ds) {
    var source =
        PostgresExtension.serviceRole(AuditStoreTest.class, "audit_owner", "audit").dataSource();
    var store = new AuditStore(source);
    var tenant = UUID.randomUUID();
    var mapper = JsonMapper.builder().build();
    var data =
        mapper.readTree(
            "{\"actor\":{\"type\":\"user\",\"id\":\"export_actor\"},\"action\":\"org.member.update\",\"result\":\"success\"}");
    var event =
        new ReceivedEvent(
            UUID.randomUUID(),
            "audit.recorded",
            "auriga/org",
            null,
            Instant.now(),
            tenant,
            "1",
            null,
            data);
    store.accept(event);
    store.accept(event);
    var p =
        new AurigaPrincipal(
            "admin",
            tenant,
            PrincipalType.USER,
            TokenContext.ADMIN,
            null,
            null,
            null,
            List.of(),
            Set.of("audit.events.read"),
            Instant.now(),
            null,
            "jti");
    RequestContext.start("export", null)
        .withPrincipal(p)
        .run(
            () -> {
              assertThat(
                      store.query(null, null, "export_actor", "", "", "", null, 50, false).items())
                  .hasSize(1);
              new org.springframework.transaction.support.TransactionTemplate(
                      new org.springframework.jdbc.support.JdbcTransactionManager(source))
                  .executeWithoutResult(
                      status -> {
                        for (int i = 0; i < 1000; i++)
                          store.accept(
                              new ReceivedEvent(
                                  UUID.randomUUID(),
                                  "audit.recorded",
                                  "auriga/org",
                                  null,
                                  Instant.now(),
                                  tenant,
                                  "1",
                                  null,
                                  data));
                      });
              assertThatThrownBy(
                      () -> store.query(null, null, "export_actor", "", "", "", null, 1000, true))
                  .isInstanceOf(IllegalArgumentException.class);
              assertThat(
                      store.query(null, null, "export_actor", "", "", "", null, 1, false).items())
                  .hasSize(1);
              assertThat(store.detail(event.id())).isNotNull();
            });
  }

  @Test
  void nameFilterAndCsvRespectTenantTypeAndPermissions() {
    var store =
        new AuditStore(
            PostgresExtension.serviceRole(AuditStoreTest.class, "audit_owner", "audit")
                .dataSource());
    var tenant = UUID.randomUUID();
    var first = UUID.randomUUID();
    var second = UUID.randomUUID();
    var json = JsonMapper.builder().build();
    var action = "org.member.testnames";
    for (int i = 0; i < 4; i++) {
      var event = json.createObjectNode().put("action", action).put("result", "success");
      event
          .putObject("actor")
          .put("type", i == 2 ? "device" : "user")
          .put("id", (i == 1 ? second : first).toString());
      store.accept(
          new ReceivedEvent(
              UUID.randomUUID(),
              "audit.recorded",
              "auriga/org",
              null,
              Instant.now().plusSeconds(i),
              i == 3 ? UUID.randomUUID() : tenant,
              "1",
              null,
              event));
    }
    var names =
        new auriga.org.api.MemberNames() {
          public Set<UUID> matching(String fragment) {
            assertThat(fragment).isEqualTo("张");
            return Set.of(first, second);
          }

          public Map<String, String> byId(Set<UUID> ids) {
            assertThat(ids).containsExactlyInAnyOrder(first, second);
            return Map.of(first.toString(), "张三", second.toString(), "=张,\"四\"");
          }
        };
    var api = new AuditController(store, names);
    for (boolean allowed : List.of(true, false)) {
      var permissions =
          allowed ? Set.of("audit.events.read", "org.members.read") : Set.of("audit.events.read");
      var principal =
          new AurigaPrincipal(
              "admin",
              tenant,
              PrincipalType.USER,
              TokenContext.ADMIN,
              null,
              null,
              null,
              List.of(),
              permissions,
              Instant.now(),
              null,
              "jti");
      RequestContext.start("names", null)
          .withPrincipal(principal)
          .run(
              () -> {
                var page = api.list(null, null, "张", action, "", "", null, 1);
                assertThat(page.total()).isEqualTo(allowed ? 2 : 0);
                assertThat(
                        api.list(null, null, second.toString(), action, "", "", null, 10).total())
                    .isEqualTo(1);
                var csv = api.export(null, null, "", action, "", "").getBody().get("csv");
                assertThat(csv)
                    .startsWith("\ufefftime,actor,action,target,result,ip,traceId,actorName\r\n")
                    .contains(first.toString(), second.toString());
                if (allowed) {
                  assertThat(page.nextCursor()).isNotNull();
                  assertThat(
                          api.list(null, null, "张", action, "", "", page.nextCursor(), 1)
                              .items()
                              .getFirst()
                              .path("actor")
                              .path("id")
                              .asText())
                      .isEqualTo(first.toString());
                  assertThat(csv).containsOnlyOnce("张三").contains("\"'=张,\"\"四\"\"\"");
                  var filtered = api.export(null, null, "张", action, "", "").getBody().get("csv");
                  assertThat(filtered.lines().count()).isEqualTo(3);
                  assertThat(filtered).contains(first.toString(), second.toString(), "张三");
                } else assertThat(csv).doesNotContain("张");
              });
    }
  }

  @Test
  void permissionIsExactAndAdminOnly() {
    var factory =
        new org.springframework.aop.framework.ProxyFactory(new AuditController(null, null));
    factory.setProxyTargetClass(true);
    factory.addAdvisor(new AuthorizationAdvisor(Clock.systemUTC()));
    var controller = (AuditController) factory.getProxy();
    assertThatThrownBy(() -> controller.list(null, null, "", "", "", "", null, 50))
        .isInstanceOf(auriga.common.error.AurigaException.class);
    for (var context : List.of(TokenContext.ADMIN, TokenContext.PORTAL)) {
      var permissions =
          context == TokenContext.ADMIN ? Set.of("audit.*") : Set.of("audit.events.read");
      var principal =
          new AurigaPrincipal(
              "admin",
              UUID.randomUUID(),
              PrincipalType.USER,
              context,
              null,
              null,
              null,
              List.of(),
              permissions,
              Instant.now(),
              null,
              "jti");
      RequestContext.start("denied", null)
          .withPrincipal(principal)
          .run(
              () ->
                  assertThatThrownBy(() -> controller.list(null, null, "", "", "", "", null, 50))
                      .isInstanceOf(auriga.common.error.AurigaException.class));
    }
  }

  @Test
  void csvNeutralizesFormulaAndQuotes() {
    assertThat(AuditController.cell("=SUM(1,2)")).contains("'=SUM");
    assertThat(AuditController.cell(" =1\n+2")).startsWith("\"'");
  }
}
