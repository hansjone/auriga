package auriga.org;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class EntryMonitorTest {
  @Test
  void checksOnlyRootAndDoesNotFollowOrPublishRedirects() throws Exception {
    var hits = new AtomicInteger();
    var status = new AtomicInteger(302);
    var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext(
        "/",
        exchange -> {
          hits.incrementAndGet();
          exchange.getResponseHeaders().add("Location", "/sensitive");
          exchange.sendResponseHeaders(status.get(), -1);
          exchange.close();
        });
    var origin = "http://127.0.0.1:" + server.getAddress().getPort();
    server.start();
    try (var monitor = new EntryMonitor(Clock.fixed(Instant.EPOCH, ZoneOffset.UTC))) {
      try {
        assertNull(monitor.sample(origin + "/admin"));
        assertNull(monitor.sample(origin + "?query"));
        var value = monitor.sample(origin);
        assertEquals("reachable", value.path("state").asString());
        assertEquals(302, value.path("httpStatus").asInt());
        assertEquals(Instant.EPOCH.toString(), value.path("checkedAt").asString());
        assertFalse(value.has("expiresAt"));
        assertFalse(value.toString().contains("sensitive"));
        assertEquals(1, hits.get());
        status.set(503);
        assertEquals("http_error", monitor.sample(origin).path("state").asString());
      } finally {
        server.stop(0);
      }
      assertEquals("unreachable", monitor.sample(origin).path("state").asString());
    }
  }
}
