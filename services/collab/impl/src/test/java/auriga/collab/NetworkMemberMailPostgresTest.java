package auriga.collab;

import static org.junit.jupiter.api.Assertions.*;

import auriga.collab.app.*;
import auriga.collab.app.NetworkMemberMail.Letter;
import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.grpc.*;
import auriga.common.persistence.*;
import auriga.common.security.*;
import auriga.contracts.iam.v1.*;
import auriga.testsupport.PostgresExtension;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;
import io.grpc.stub.StreamObserver;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.security.core.context.SecurityContextHolder;
import tools.jackson.databind.node.ObjectNode;

@ExtendWith(PostgresExtension.class)
class NetworkMemberMailPostgresTest {
  static NetworkMemberMail mail;
  static TenantTransactionManager manager;
  final UUID tenant = UUID.randomUUID(),
      a = UUID.randomUUID(),
      b = UUID.randomUUID(),
      other = UUID.randomUUID();

  @BeforeAll
  static void migrate() {
    var roles =
        PostgresExtension.serviceRoles(
            NetworkMemberMailPostgresTest.class, "mail_owner", "mail_runtime", "collab");
    CommonMigrations.migrate(roles.owner().dataSource(), "collab");
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("collab")
                .locations("classpath:db/collab")
                .load())
        .migrate();
    manager = new TenantTransactionManager(roles.runtime().dataSource());
    mail = new NetworkMemberMail(manager);
  }

  NetworkMailMember person(UUID id) {
    return NetworkMailMember.newBuilder()
        .setMemberId(id.toString())
        .setDisplayName("Member " + id)
        .build();
  }

  ObjectNode send(UUID sender, Letter l) {
    return mail.send(person(sender), person(l.recipient()), l);
  }

  Letter letter(UUID recipient, UUID parent, boolean agent, boolean automatic) {
    return new Letter(
        UUID.randomUUID(), recipient, "Subject", "Private body", parent, agent, automatic);
  }

  @Test
  void deviceControllerRequiresCurrentAuthorityAndRejectsForgedSender() throws Exception {
    UUID device = UUID.randomUUID();
    var service =
        new NetworkMailDirectoryServiceGrpc.NetworkMailDirectoryServiceImplBase() {
          @Override
          public void listNetworkMailMembers(
              ListNetworkMailMembersRequest request,
              StreamObserver<ListNetworkMailMembersResponse> observer) {
            var result = ListNetworkMailMembersResponse.newBuilder();
            if (request.getActorId().equals(a.toString())
                && request.getDeviceId().equals(device.toString())) {
              result.setActor(person(a));
              if (request.getRecipientId().equals(b.toString())) result.addItems(person(b));
            }
            observer.onNext(result.build());
            observer.onCompleted();
          }
        };
    var server =
        NettyServerBuilder.forAddress(new InetSocketAddress("127.0.0.1", 0))
            .addService(service)
            .build()
            .start();
    var channel =
        GrpcChannels.open(
            "127.0.0.1:" + server.getPort(),
            new AurigaClientInterceptor(() -> "test", Duration.ofSeconds(2)));
    try {
      var controller = new NetworkMailController(mail, channel);
      TenantContext.run(
          tenant,
          () -> {
            String input =
                "{\"requestId\":\""
                    + UUID.randomUUID()
                    + "\",\"recipientId\":\""
                    + b
                    + "\",\"subject\":\"Topic\",\"text\":\"private\"}";
            byte[] bytes = input.getBytes(StandardCharsets.UTF_8);
            SecurityContextHolder.clearContext();
            assertThrows(AurigaException.class, () -> controller.send(bytes));
            for (var type : List.of(PrincipalType.USER, PrincipalType.DEVICE)) {
              SecurityContextHolder.getContext()
                  .setAuthentication(
                      new AurigaAuthentication(
                          new AurigaPrincipal(
                              a.toString(),
                              tenant,
                              type,
                              type == PrincipalType.USER
                                  ? TokenContext.PORTAL
                                  : TokenContext.DEVICE,
                              UUID.randomUUID().toString(),
                              device.toString(),
                              "member",
                              List.of(),
                              Set.of("auriga.connect.collab.use"),
                              null,
                              null,
                              null)));
              if (type == PrincipalType.USER)
                assertThrows(AurigaException.class, () -> controller.send(bytes));
            }
            assertThrows(
                AurigaException.class,
                () ->
                    controller.send(
                        input
                            .replace("{", "{\"senderId\":\"forged\",")
                            .getBytes(StandardCharsets.UTF_8)));
            assertThrows(
                AurigaException.class,
                () ->
                    controller.send(
                        input
                            .replace(b.toString(), other.toString())
                            .getBytes(StandardCharsets.UTF_8)));
            for (String blank : List.of("\u00A0", "\uFEFF", "\u202F")) {
              assertThrows(
                  AurigaException.class,
                  () ->
                      controller.send(
                          input.replace("Topic", blank).getBytes(StandardCharsets.UTF_8)));
              assertThrows(
                  AurigaException.class,
                  () ->
                      controller.send(
                          input.replace("private", blank).getBytes(StandardCharsets.UTF_8)));
            }
            for (String unit : List.of("文", "🌟")) {
              var full =
                  input
                      .replace("private", unit.repeat(8000))
                      .replace("Topic", unit.repeat(160))
                      .replaceFirst("[a-f0-9-]{36}", UUID.randomUUID().toString());
              assertThrows(
                  AurigaException.class,
                  () -> NetworkJson.parse(full.getBytes(StandardCharsets.UTF_8)));
              assertThrows(
                  AurigaException.class,
                  () ->
                      controller.send(
                          full.replace(unit.repeat(8000), unit.repeat(8001))
                              .getBytes(StandardCharsets.UTF_8)));
              var receipt = controller.send(full.getBytes(StandardCharsets.UTF_8)).getBody();
              assertEquals(
                  unit.repeat(8000),
                  mail.read(b, UUID.fromString(receipt.path("id").asString()), false)
                      .path("text")
                      .asString());
            }
            var result = controller.send(bytes);
            assertEquals("no-store", result.getHeaders().getCacheControl());
            assertEquals(result.getBody(), controller.send(bytes).getBody());
            assertEquals(3, controller.list("sent", null, 20).getBody().path("items").size());
            assertEquals(3, mail.list(b, true, null, 20).path("unreadCount").asInt());
          });
    } finally {
      SecurityContextHolder.clearContext();
      channel.shutdownNow();
      server.shutdownNow();
    }
  }

  @Test
  void memberVisibilityReadAndPagination() {
    var first = letter(b, null, false, false);
    UUID id =
        TenantContext.call(
            tenant,
            () -> {
              var original = send(a, first);
              assertEquals(original, send(a, first));
              assertThrows(
                  AurigaException.class,
                  () ->
                      send(
                          a,
                          new Letter(
                              first.request(), b, "Other", "Private body", null, false, false)));
              UUID message = UUID.fromString(original.path("id").asString());
              assertEquals(1, mail.list(b, true, null, 1).path("unreadCount").asInt());
              assertFalse(mail.read(b, message, false).has("readAt"));
              assertFalse(mail.read(a, message, true).has("readAt"));
              assertEquals("Private body", mail.read(b, message, true).path("text").asString());
              assertTrue(mail.read(b, message, true).has("readAt"));
              assertFalse(mail.read(a, message, false).has("readAt"));
              assertEquals(0, mail.list(b, true, null, 1).path("unreadCount").asInt());
              assertThrows(AurigaException.class, () -> mail.read(other, message, true));
              assertThrows(
                  AurigaException.class, () -> send(b, letter(other, message, false, false)));
              send(a, letter(b, null, false, false));
              var page = mail.list(b, true, null, 1);
              assertFalse(page.path("items").get(0).has("text"));
              assertEquals(
                  message.toString(),
                  mail.list(b, true, UUID.fromString(page.path("nextCursor").asString()), 1)
                      .path("items")
                      .get(0)
                      .path("id")
                      .asString());
              assertEquals(2, mail.list(a, false, null, 10).path("items").size());
              return message;
            });
    TenantContext.run(
        UUID.randomUUID(),
        () -> {
          assertEquals(0, mail.list(b, true, null, 10).path("items").size());
          assertThrows(AurigaException.class, () -> mail.read(b, id, true));
        });
  }

  @Test
  void inboxCheckpointCannotOvertakeUncommittedMailFromAnotherSender() throws Exception {
    try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
      var inserted = new CountDownLatch(1);
      var release = new CountDownLatch(1);
      var first =
          pool.submit(
              () ->
                  TenantContext.call(
                      tenant,
                      () ->
                          new org.springframework.transaction.support.TransactionTemplate(manager)
                              .execute(
                                  s -> {
                                    var row = send(a, letter(b, null, false, false));
                                    inserted.countDown();
                                    try {
                                      assertTrue(release.await(15, TimeUnit.SECONDS));
                                    } catch (InterruptedException e) {
                                      throw new AssertionError(e);
                                    }
                                    return row.path("id").asString();
                                  })));
      assertTrue(inserted.await(10, TimeUnit.SECONDS));
      var second =
          pool.submit(
              () ->
                  TenantContext.call(
                      tenant,
                      () -> send(other, letter(b, null, false, false)).path("id").asString()));
      try {
        assertThrows(TimeoutException.class, () -> second.get(400, TimeUnit.MILLISECONDS));
        TenantContext.run(
            tenant, () -> assertEquals(0, mail.list(b, true, null, 20).path("items").size()));
      } finally {
        release.countDown();
      }
      String old = first.get(10, TimeUnit.SECONDS), recent = second.get(10, TimeUnit.SECONDS);
      TenantContext.run(
          tenant,
          () -> {
            var rows = mail.list(b, true, null, 20).path("items");
            assertEquals(recent, rows.get(0).path("id").asString());
            assertEquals(old, rows.get(1).path("id").asString());
          });
    }
  }

  @Test
  void twoDevicesCannotAutoReplyTwiceOrLoop() throws Exception {
    var id =
        TenantContext.call(
            tenant,
            () -> UUID.fromString(send(a, letter(b, null, false, false)).path("id").asString()));
    try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
      Callable<Boolean> reply =
          () ->
              TenantContext.call(
                  tenant,
                  () -> {
                    try {
                      send(b, letter(a, id, true, true));
                      return true;
                    } catch (AurigaException e) {
                      assertEquals("common.conflict", e.errorCode().code());
                      return false;
                    }
                  });
      var x = pool.submit(reply);
      var y = pool.submit(reply);
      assertNotEquals(x.get(), y.get());
    }
    TenantContext.run(
        tenant,
        () -> {
          assertTrue(mail.read(b, id, false).path("autoReplied").asBoolean());
          var reply = mail.list(a, true, null, 5).path("items").get(0);
          assertTrue(reply.path("autoReply").asBoolean());
          var parent = UUID.fromString(reply.path("id").asString());
          assertThrows(AurigaException.class, () -> send(a, letter(b, parent, true, true)));
          var manual = UUID.fromString(send(b, letter(a, null, true, false)).path("id").asString());
          assertThrows(AurigaException.class, () -> send(a, letter(b, manual, true, true)));
          assertThrows(AurigaException.class, () -> send(a, letter(b, id, false, true)));
          assertThrows(AurigaException.class, () -> send(a, letter(b, null, true, true)));
        });
  }
}
