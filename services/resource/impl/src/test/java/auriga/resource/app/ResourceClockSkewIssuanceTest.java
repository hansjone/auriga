package auriga.resource.app;

import static auriga.resource.web.ResourceBody.JSON;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.common.events.EventPublisher;
import auriga.resource.persistence.ResourceStore;
import auriga.resource.persistence.ResourceWorkflowStore;
import java.security.KeyPairGenerator;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.HashMap;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.node.ObjectNode;

class ResourceClockSkewIssuanceTest {
  @Test
  void issuedCredentialsBackdateBySixtySecondsAndVerifyForLaggingClients() throws Exception {
    var generator = KeyPairGenerator.getInstance("Ed25519");
    var release = generator.generateKeyPair();
    var revocation = generator.generateKeyPair();
    var downgrade = generator.generateKeyPair();
    var signing =
        new ResourceSigning(
            "rel-1",
            release.getPrivate(),
            "rev-1",
            revocation.getPrivate(),
            "dwn-1",
            downgrade.getPrivate());
    var trustRoot = JSON.createObjectNode();
    trustRoot.set(
        "release",
        JSON.createObjectNode()
            .put("kid", "rel-1")
            .put(
                "publicKeySpkiBase64",
                Base64.getEncoder().encodeToString(release.getPublic().getEncoded())));
    trustRoot.set(
        "revocation",
        JSON.createObjectNode()
            .put("kid", "rev-1")
            .put(
                "publicKeySpkiBase64",
                Base64.getEncoder().encodeToString(revocation.getPublic().getEncoded())));
    trustRoot.set(
        "downgrade",
        JSON.createObjectNode()
            .put("kid", "dwn-1")
            .put(
                "publicKeySpkiBase64",
                Base64.getEncoder().encodeToString(downgrade.getPublic().getEncoded())));
    var trust = new CatalogTrust(trustRoot);

    var serverNow = Instant.parse("2026-12-28T11:41:54.179Z");
    var expectedIssuedAt = serverNow.minusSeconds(ResourceSigning.ISSUED_AT_SKEW_SECONDS);
    var clock = Clock.fixed(serverNow, ZoneOffset.UTC);

    var tenant = UUID.fromString("019a0000-0000-7000-8000-000000000001");
    var account = UUID.fromString("019a0000-0000-7000-8000-000000000002");
    var pkgId = UUID.fromString("019a0000-0000-7000-8000-000000000003");
    var verId = UUID.fromString("019a0000-0000-7000-8000-000000000004");

    var payloadBytes = "synthetic-plugin-archive".getBytes();
    var payloadDigest = CatalogManifest.digest(payloadBytes);
    var manifest =
        JSON.createObjectNode()
            .put("schemaVersion", 1)
            .put("kind", "plugin")
            .put("name", "example-plugin")
            .put("version", "1.0.0")
            .put("license", "MIT");
    manifest.set("author", JSON.createObjectNode().put("displayName", "Example"));
    manifest.set("displayName", JSON.createObjectNode().put("en", "Example").put("zh-CN", "示例"));
    manifest.set(
        "description", JSON.createObjectNode().put("en", "Example plugin").put("zh-CN", "示例插件"));
    manifest.set(
        "plugin",
        JSON.createObjectNode()
            .put("packageName", "example-plugin")
            .put("dshVersionRange", ">=0.2.0"));
    var permissions = JSON.createObjectNode();
    permissions.set("tools", JSON.createArrayNode());
    permissions.set("outboundHosts", JSON.createArrayNode());
    permissions.set("dataAccess", JSON.createArrayNode());
    manifest.set("permissions", permissions);
    manifest.set("runtimes", JSON.createArrayNode());
    manifest.set(
        "signature", JSON.createObjectNode().put("mode", "detached").put("algorithm", "Ed25519"));
    var artifacts = manifest.putArray("artifacts");
    artifacts.add(
        JSON.createObjectNode()
            .put("id", "payload")
            .put("role", "payload")
            .put("digest", payloadDigest)
            .put("sizeBytes", payloadBytes.length)
            .put("mediaType", "application/gzip")
            .put("os", "any")
            .put("arch", "any"));
    var rawManifest = manifest.toString();
    var manifestDigest = CatalogManifest.digest(rawManifest.getBytes());

    var tx = mock(ResourceStore.class);
    var db = mock(ResourceWorkflowStore.class);
    var access = mock(ResourceAccess.class);
    var events = mock(EventPublisher.class);
    var operations = new ResourceOperations(tx, db, access, events, clock);
    var catalog =
        new CatalogWorkflow(
            tx, db, access, operations, () -> null, () -> signing, () -> true, null, events, clock);

    var versionRow = new HashMap<String, Object>();
    versionRow.put("package_id", pkgId);
    versionRow.put("id", verId);
    versionRow.put("version", "1.0.0");
    versionRow.put("digest", manifestDigest);
    versionRow.put("manifest", rawManifest);
    var reader = new ResourceAccess.Reader(tenant, account, false, Set.of(), true);

    var envelope = catalog.envelope(reader, versionRow, 1L);
    var envIssuedAt = Instant.parse(envelope.path("statement").path("issuedAt").asString());
    var envNotAfter = Instant.parse(envelope.path("notAfter").asString());
    assertEquals(expectedIssuedAt, envIssuedAt);
    assertEquals(Duration.ofHours(24), Duration.between(envIssuedAt, envNotAfter));

    // Also verify ResourceMemberDelivery.revocations() backdates by 60s with exact 24h window.
    var savedRevocations = new AtomicReference<ObjectNode>();
    when(db.revocations()).thenReturn(null);
    when(db.needsRevocationSignature()).thenReturn(true);
    doAnswer(
            call -> {
              savedRevocations.set(call.getArgument(0));
              return null;
            })
        .when(db)
        .saveRevocations(any());
    var memberDelivery =
        new ResourceMemberDelivery(
            tx, db, access, mock(ResourceWorkflow.class), () -> signing, events, clock);
    var revList = TenantContext.call(tenant, memberDelivery::revocations);
    var revIssuedAt = Instant.parse(revList.path("issuedAt").asString());
    var revExpiresAt = Instant.parse(revList.path("expiresAt").asString());
    assertEquals(expectedIssuedAt, revIssuedAt);
    assertEquals(Duration.ofHours(24), Duration.between(revIssuedAt, revExpiresAt));

    // Verify a client whose clock lags behind the server by 59s passes CatalogTrust immediately.
    var releaseInput = JSON.createObjectNode().put("protocol", 2);
    releaseInput.set("envelope", envelope);
    releaseInput.put("rawManifest", rawManifest);
    releaseInput.set(
        "artifactBytes",
        JSON.createObjectNode().put("payload", Base64.getEncoder().encodeToString(payloadBytes)));
    releaseInput.set(
        "expected",
        JSON.createObjectNode()
            .put("tenantId", tenant.toString())
            .put("packageId", pkgId.toString())
            .put("versionId", verId.toString())
            .put("kind", "plugin"));
    releaseInput.put("now", ResourceSigning.time(serverNow.minusSeconds(59)));

    var revocationInput = JSON.createObjectNode();
    revocationInput.set("release", releaseInput);
    revocationInput.set("list", revList);
    assertDoesNotThrow(() -> trust.verify("revocation", revocationInput));

    // A client lagging beyond 60s (e.g. 61s) is still rejected by strict validWindow.
    var beyondSkew = releaseInput.deepCopy();
    ((ObjectNode) beyondSkew).put("now", ResourceSigning.time(serverNow.minusSeconds(61)));
    var beyondRev = JSON.createObjectNode();
    beyondRev.set("release", beyondSkew);
    beyondRev.set("list", revList);
    var rejected =
        assertThrows(IllegalArgumentException.class, () -> trust.verify("revocation", beyondRev));
    assertEquals("release_expired", rejected.getMessage());
  }

  @Test
  void legacyResourceWorkflowEnvelopeAlsoBackdatesBySixtySeconds() throws Exception {
    var generator = KeyPairGenerator.getInstance("Ed25519");
    var release = generator.generateKeyPair();
    var revocation = generator.generateKeyPair();
    var signing =
        new ResourceSigning("rel-1", release.getPrivate(), "rev-1", revocation.getPrivate());
    var serverNow = Instant.parse("2026-12-28T11:41:54.179Z");
    var expectedIssuedAt = serverNow.minusSeconds(ResourceSigning.ISSUED_AT_SKEW_SECONDS);
    var clock = Clock.fixed(serverNow, ZoneOffset.UTC);

    var workflow =
        new ResourceWorkflow(
            mock(ResourceStore.class),
            mock(ResourceWorkflowStore.class),
            mock(ResourceAccess.class),
            mock(ResourceOperations.class),
            () -> null,
            () -> signing,
            mock(EventPublisher.class),
            clock);
    var row = new HashMap<String, Object>();
    row.put("version", "1.0.0");
    row.put("digest", "sha256:" + "a".repeat(64));
    row.put(
        "manifest",
        JSON.createObjectNode()
            .set(
                "manifest",
                JSON.createObjectNode()
                    .put("name", "legacy-plugin")
                    .put("os", "any")
                    .put("arch", "any"))
            .toString());
    var env = workflow.envelope(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), row, 1L);
    var issuedAt = Instant.parse(env.path("statement").path("issuedAt").asString());
    var notAfter = Instant.parse(env.path("notAfter").asString());
    assertEquals(expectedIssuedAt, issuedAt);
    assertEquals(Duration.ofHours(24), Duration.between(issuedAt, notAfter));
  }

  @Test
  void catalogDeliveryRefreshDowngradeBackdatesAndRemainsMonotonic() throws Exception {
    var generator = KeyPairGenerator.getInstance("Ed25519");
    var release = generator.generateKeyPair();
    var revocation = generator.generateKeyPair();
    var downgrade = generator.generateKeyPair();
    var signing =
        new ResourceSigning(
            "rel-1",
            release.getPrivate(),
            "rev-1",
            revocation.getPrivate(),
            "dwn-1",
            downgrade.getPrivate());

    var t0 = Instant.parse("2026-12-28T12:00:00Z");
    var current = new AtomicReference<>(t0);
    var mutableClock =
        new Clock() {
          @Override
          public java.time.ZoneId getZone() {
            return ZoneOffset.UTC;
          }

          @Override
          public Clock withZone(java.time.ZoneId zone) {
            return this;
          }

          @Override
          public Instant instant() {
            return current.get();
          }
        };
    var tx = mock(ResourceStore.class);
    var db = mock(ResourceWorkflowStore.class);
    var access = mock(ResourceAccess.class);
    var events = mock(EventPublisher.class);
    var operations = new ResourceOperations(tx, db, access, events, mutableClock);
    var catalog =
        new CatalogWorkflow(
            tx,
            db,
            access,
            operations,
            () -> null,
            () -> signing,
            () -> true,
            null,
            events,
            mutableClock);
    var delivery =
        new CatalogDelivery(
            tx,
            db,
            access,
            catalog,
            mock(ResourceMemberDelivery.class),
            mock(CatalogEvents.class),
            mutableClock,
            new ResourceCursor(new byte[32], mutableClock),
            () -> null);

    var method = CatalogDelivery.class.getDeclaredMethod("refreshDowngrade", ObjectNode.class);
    method.setAccessible(true);

    // Prepare an authorization about to expire in 20s whose previous issuedAt was t0 - 580s.
    var prevIssued = t0.minusSeconds(580);
    var auth =
        JSON.createObjectNode()
            .put("schemaVersion", 2)
            .put("purpose", "downgrade")
            .put("authorizationId", UUID.randomUUID().toString())
            .put("ownerId", UUID.randomUUID().toString())
            .put("instanceId", UUID.randomUUID().toString())
            .put("fromReleaseSequence", 2)
            .put("toReleaseSequence", 1)
            .put("issuedAt", ResourceSigning.time(prevIssued))
            .put("expiresAt", ResourceSigning.time(prevIssued.plusSeconds(600)))
            .put("reason", "revocation");
    auth.set("identity", JSON.createObjectNode().put("packageId", UUID.randomUUID().toString()));
    var resource = JSON.createObjectNode();
    resource.set("downgradeAuthorization", signing.signDowngrade(auth));

    method.invoke(delivery, resource);
    var refreshed = resource.path("downgradeAuthorization");
    var refreshedIssued = Instant.parse(refreshed.path("issuedAt").asString());
    var refreshedExpires = Instant.parse(refreshed.path("expiresAt").asString());
    assertEquals(t0.minusSeconds(ResourceSigning.ISSUED_AT_SKEW_SECONDS), refreshedIssued);
    assertEquals(Duration.ofSeconds(600), Duration.between(refreshedIssued, refreshedExpires));
    assertFalse(refreshedIssued.isBefore(prevIssued));

    // If a pre-existing grant had a newer issuedAt than now - 60s, refresh stays monotonic.
    var futurePrevIssued = t0.minusSeconds(10);
    var resource2 = JSON.createObjectNode();
    var auth2 = auth.deepCopy();
    auth2.put("issuedAt", ResourceSigning.time(futurePrevIssued));
    auth2.put("expiresAt", ResourceSigning.time(t0.plusSeconds(10)));
    resource2.set("downgradeAuthorization", signing.signDowngrade(auth2));
    method.invoke(delivery, resource2);
    var refreshed2 = resource2.path("downgradeAuthorization");
    var refreshed2Issued = Instant.parse(refreshed2.path("issuedAt").asString());
    assertEquals(futurePrevIssued, refreshed2Issued);
    assertEquals(
        Duration.ofSeconds(600),
        Duration.between(refreshed2Issued, Instant.parse(refreshed2.path("expiresAt").asString())));
  }
}
