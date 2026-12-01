package auriga.iam.api;

import auriga.common.security.*;
import jakarta.servlet.http.*;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.*;

/** Runs after bearer authentication, only on the mapped business routes. */
public final class DeviceBusinessRequests implements WebMvcConfigurer, HandlerInterceptor {
  private final DeviceBusinessAccess authority;
  private final String[] paths;
  private final String[] excluded;

  public DeviceBusinessRequests(
      DeviceBusinessAccess authority, String[] paths, String... excluded) {
    this.authority = authority;
    this.paths = paths.clone();
    this.excluded = excluded.clone();
  }

  @Override
  public void addInterceptors(InterceptorRegistry registry) {
    registry.addInterceptor(this).addPathPatterns(paths).excludePathPatterns(excluded);
  }

  @Override
  public boolean preHandle(
      HttpServletRequest request, HttpServletResponse response, Object handler) {
    if (handler instanceof HandlerMethod method
        && !AuthorizationRules.isPublic(method.getMethod(), method.getBeanType())) {
      var actor = AuthorizationRules.currentPrincipal().orElse(null);
      if (actor != null && actor.type() == PrincipalType.DEVICE) authority.check(actor);
    }
    return true;
  }
}
