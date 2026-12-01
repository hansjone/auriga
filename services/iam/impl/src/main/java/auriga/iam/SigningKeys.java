package auriga.iam;

import com.nimbusds.jose.jwk.*;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import java.time.*;
import java.util.*;
import tools.jackson.databind.node.ObjectNode;

/**
 * JWKS publication is committed before activation; old verification keys survive token lifetime.
 */
public final class SigningKeys {
  public static final UUID PLATFORM = new UUID(0, 0);
  private static final Duration CACHE_TTL = Duration.ofSeconds(5);

  private record CacheSlot<T>(long epoch, T value, Instant loadedAt, Instant expiresAt) {
    boolean validAt(Instant now) {
      return value != null && !now.isBefore(loadedAt) && now.isBefore(expiresAt);
    }
  }

  private final IamStore store;
  private final Secrets secrets;
  private final Clock clock;
  private final Duration propagation;
  private final Object currentLock = new Object();
  private final Object jwksLock = new Object();
  private final java.util.concurrent.atomic.AtomicReference<CacheSlot<ECKey>> currentSlot =
      new java.util.concurrent.atomic.AtomicReference<>(
          new CacheSlot<>(0L, null, Instant.EPOCH, Instant.EPOCH));
  private final java.util.concurrent.atomic.AtomicReference<CacheSlot<ObjectNode>> jwksSlot =
      new java.util.concurrent.atomic.AtomicReference<>(
          new CacheSlot<>(0L, null, Instant.EPOCH, Instant.EPOCH));

  public SigningKeys(IamStore store, Secrets secrets, Clock clock, Duration propagation) {
    this.store = store;
    this.secrets = secrets;
    this.clock = clock;
    this.propagation = propagation;
    if (propagation.compareTo(Duration.ofSeconds(30)) < 0)
      throw new IllegalArgumentException("JWKS propagation must be at least 30 seconds");
  }

  public String publishNext() {
    String kid =
        store.isolated(
            PLATFORM,
            () -> {
              store.lock("signing-keys");
              try {
                String id = auriga.common.persistence.UuidV7.next().toString();
                ECKey key = new ECKeyGenerator(Curve.P_256).keyID(id).generate();
                store.insert(
                    "signing_key",
                    id,
                    Json.object(
                        "kid",
                        id,
                        "state",
                        "next",
                        "publishedAt",
                        clock.instant().toString(),
                        "private",
                        secrets.encrypt(key.toJSONString(), "signing:" + id),
                        "public",
                        Json.read(key.toPublicJWK().toJSONString())),
                    null);
                return id;
              } catch (com.nimbusds.jose.JOSEException e) {
                throw new IllegalStateException(e);
              }
            });
    invalidateCache();
    return kid;
  }

  public void activate(String kid) {
    store.isolated(
        PLATFORM,
        () -> {
          store.lock("signing-keys");
          ObjectNode next = store.get("signing_key", kid, true);
          IamError.require(
              next != null && next.path("state").asString().equals("next"),
              "invalid_key_state",
              409);
          IamError.require(
              !clock
                  .instant()
                  .isBefore(Instant.parse(next.path("publishedAt").asString()).plus(propagation)),
              "key_not_propagated",
              409);
          for (ObjectNode old : store.all("signing_key"))
            if (old.path("state").asString().equals("current")) {
              old.put("state", "retiring");
              old.put("retainUntil", clock.instant().plusSeconds(360).toString());
              store.save("signing_key", old);
            }
          next.put("state", "current");
          store.save("signing_key", next);
          return null;
        });
    invalidateCache();
  }

  private void invalidateCache() {
    currentSlot.updateAndGet(
        prev -> new CacheSlot<>(prev.epoch() + 1, null, Instant.EPOCH, Instant.EPOCH));
    jwksSlot.updateAndGet(
        prev -> new CacheSlot<>(prev.epoch() + 1, null, Instant.EPOCH, Instant.EPOCH));
  }

  public ECKey current() {
    Instant now = clock.instant();
    CacheSlot<ECKey> slot = currentSlot.get();
    if (slot.validAt(now)) return slot.value();
    synchronized (currentLock) {
      now = clock.instant();
      slot = currentSlot.get();
      if (slot.validAt(now)) return slot.value();
      ECKey loaded =
          store.isolated(
              PLATFORM,
              () ->
                  store.all("signing_key").stream()
                      .filter(k -> k.path("state").asString().equals("current"))
                      .findFirst()
                      .map(this::privateKey)
                      .orElseThrow(() -> IamError.error("signing_key_unavailable", 503)));
      Instant loadedAt = clock.instant();
      currentSlot.compareAndSet(
          slot, new CacheSlot<>(slot.epoch(), loaded, loadedAt, loadedAt.plus(CACHE_TTL)));
      return loaded;
    }
  }

  private ECKey privateKey(ObjectNode row) {
    try {
      return ECKey.parse(
          secrets.decrypt(row.path("private").asString(), "signing:" + row.path("kid").asString()));
    } catch (java.text.ParseException e) {
      throw new IllegalStateException(e);
    }
  }

  /** Authoritative uncached JWKS for HTTP publication so propagation stays within HTTP max-age. */
  public ObjectNode jwks() {
    return loadJwks();
  }

  /** Short-lived in-process JWKS cache for high-QPS internal verification with miss fallback. */
  ObjectNode jwksCached() {
    Instant now = clock.instant();
    CacheSlot<ObjectNode> slot = jwksSlot.get();
    if (slot.validAt(now)) return slot.value().deepCopy();
    synchronized (jwksLock) {
      now = clock.instant();
      slot = jwksSlot.get();
      if (slot.validAt(now)) return slot.value().deepCopy();
      ObjectNode loaded = loadJwks();
      Instant loadedAt = clock.instant();
      jwksSlot.compareAndSet(
          slot, new CacheSlot<>(slot.epoch(), loaded, loadedAt, loadedAt.plus(CACHE_TTL)));
      return loaded.deepCopy();
    }
  }

  private ObjectNode loadJwks() {
    return store.isolated(
        PLATFORM,
        () ->
            Json.object(
                "keys",
                store.all("signing_key").stream()
                    .filter(
                        k ->
                            !k.path("state").asString().equals("retiring")
                                || clock
                                    .instant()
                                    .isBefore(Instant.parse(k.path("retainUntil").asString())))
                    .map(k -> k.get("public"))
                    .toList()));
  }
}
