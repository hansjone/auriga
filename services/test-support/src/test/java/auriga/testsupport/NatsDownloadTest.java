package auriga.testsupport;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class NatsDownloadTest {
  @Test
  void retriesWithFreshUrlWhenAssetDownloadFails() throws Exception {
    var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    var attempts = new AtomicInteger();
    byte[] archive = {1, 2, 3};
    server.createContext(
        "/asset",
        exchange -> {
          try (exchange) {
            attempts.incrementAndGet();
            if (exchange.getRequestURI().getRawQuery() == null) {
              exchange.sendResponseHeaders(618, -1);
            } else {
              exchange.sendResponseHeaders(200, archive.length);
              exchange.getResponseBody().write(archive);
            }
          }
        });
    server.createContext(
        "/missing",
        exchange -> {
          try (exchange) {
            attempts.incrementAndGet();
            exchange.sendResponseHeaders(404, -1);
          }
        });
    server.start();
    try {
      var base = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
      assertArrayEquals(archive, NatsServer.download(base.resolve("/asset")));
      assertEquals(2, attempts.get());
      var error =
          assertThrows(IOException.class, () -> NatsServer.download(base.resolve("/missing")));
      assertTrue(error.getMessage().endsWith("HTTP 404"));
      assertEquals(3, attempts.get());
    } finally {
      server.stop(0);
    }
  }
}
