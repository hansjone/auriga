package auriga.org;

import auriga.contracts.deploymentconfig.DeploymentAccess;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.security.cert.CertificateExpiredException;
import java.security.cert.X509Certificate;
import java.time.Clock;
import java.time.Duration;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import tools.jackson.databind.node.ObjectNode;

/** Only installation origins are probed. Requests from the browser never initiate network I/O. */
final class EntryMonitor implements AutoCloseable {
  private final Clock clock;
  private final java.util.concurrent.ScheduledExecutorService timer =
      Executors.newSingleThreadScheduledExecutor(
          Thread.ofVirtual().name("org-entry-probe").factory());
  private volatile ObjectNode portal;
  private volatile ObjectNode admin;

  EntryMonitor(Clock clock) {
    this.clock = clock;
  }

  void start(DeploymentAccess access) {
    if (access == null) return;
    timer.scheduleWithFixedDelay(
        () -> {
          portal = sample(access.portalUrl());
          if (!Thread.currentThread().isInterrupted()) admin = sample(access.adminUrl());
        },
        5,
        60,
        TimeUnit.SECONDS);
  }

  void project(ObjectNode out) {
    var p = portal;
    var a = admin;
    if (p != null) out.set("portalProbe", p.deepCopy());
    if (a != null) out.set("adminProbe", a.deepCopy());
  }

  private ObjectNode result(String state) {
    return OrgJson.object("state", state, "checkedAt", clock.instant().toString());
  }

  ObjectNode sample(String origin) {
    try {
      var uri = URI.create(origin);
      if (uri.getHost() == null
          || uri.getRawUserInfo() != null
          || uri.getRawQuery() != null
          || uri.getRawFragment() != null
          || !java.util.Set.of("", "/").contains(uri.getRawPath())
          || !java.util.Set.of("http", "https").contains(uri.getScheme())) return null;
      // A fresh connection observes certificate rotation. No proxy, cookies, redirects or
      // credentials.
      try (var client =
          HttpClient.newBuilder()
              .connectTimeout(Duration.ofSeconds(3))
              .version(HttpClient.Version.HTTP_1_1)
              .followRedirects(HttpClient.Redirect.NEVER)
              .proxy(HttpClient.Builder.NO_PROXY)
              .build()) {
        var request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(5)).GET().build();
        var response = client.send(request, HttpResponse.BodyHandlers.ofInputStream());
        try (var body = response.body()) {
          int code = response.statusCode();
          var out =
              result(code >= 200 && code < 400 ? "reachable" : "http_error")
                  .put("httpStatus", code);
          if (response.sslSession().isPresent()
              && response.sslSession().get().getPeerCertificates()[0]
                  instanceof X509Certificate cert) {
            out.put("expiresAt", cert.getNotAfter().toInstant().toString());
          }
          return out;
        }
      }
    } catch (HttpTimeoutException e) {
      return result("timeout");
    } catch (SSLException e) {
      for (Throwable cause = e; cause != null; cause = cause.getCause()) {
        if (cause instanceof CertificateExpiredException) return result("certificate_expired");
      }
      return result("tls_error");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return null;
    } catch (IOException e) {
      return result("unreachable");
    } catch (RuntimeException e) {
      return null;
    }
  }

  @Override
  public void close() {
    timer.shutdownNow();
  }
}
