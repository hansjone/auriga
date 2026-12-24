package auriga.resource.web;

import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.function.Predicate;
import org.springframework.security.web.util.matcher.IpAddressMatcher;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/** The Edge issues this binding only after checking an active cloud deployment and session. */
public final class CloudCatalogProxy implements Predicate<UUID> {
  private final List<IpAddressMatcher> proxies;

  public CloudCatalogProxy(List<String> trusted) {
    proxies = trusted.stream().map(IpAddressMatcher::new).toList();
  }

  @Override
  public boolean test(UUID client) {
    if (!(RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attrs))
      return false;
    var request = attrs.getRequest();
    var bindings = Collections.list(request.getHeaders("Auriga-Forwarded-Catalog-Cloud"));
    if (bindings.size() != 1 || proxies.stream().noneMatch(p -> p.matches(request.getRemoteAddr())))
      return false;
    try {
      var id = UUID.fromString(bindings.getFirst());
      return id.version() == 8
          && id.variant() == 2
          && id.toString().equals(bindings.getFirst())
          && (client == null || client.equals(id));
    } catch (IllegalArgumentException ignored) {
      return false;
    }
  }
}
