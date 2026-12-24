package auriga.resource;

import static org.junit.jupiter.api.Assertions.*;

import auriga.resource.web.CloudCatalogProxy;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

class CloudCatalogProxyTest {
  @Test
  void requiresTrustedPeerAndOneCanonicalBoundCloudId() {
    var proxy = new CloudCatalogProxy(List.of("192.0.2.15"));
    var request = new MockHttpServletRequest();
    String header = "Auriga-Forwarded-Catalog-Cloud";
    UUID id = UUID.fromString("5f695128-0675-8de9-be94-8a39cc493609");
    var previous = RequestContextHolder.getRequestAttributes();
    try {
      RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
      request.addHeader(header, id.toString());
      request.setRemoteAddr("192.0.2.14");
      assertFalse(proxy.test(null));
      request.setRemoteAddr("192.0.2.15");
      assertTrue(proxy.test(null));
      assertTrue(proxy.test(id));
      assertFalse(proxy.test(UUID.randomUUID()));
      request.addHeader(header, id.toString());
      assertFalse(proxy.test(id));
      request.removeHeader(header);
      assertFalse(proxy.test(null));
      request.addHeader(header, UUID.randomUUID().toString());
      assertFalse(proxy.test(null));
    } finally {
      RequestContextHolder.setRequestAttributes(previous);
    }
  }
}
