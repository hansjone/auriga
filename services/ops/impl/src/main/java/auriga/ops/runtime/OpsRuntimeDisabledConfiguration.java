package auriga.ops.runtime;

import auriga.common.security.AurigaWebSecurity;
import auriga.common.security.ProblemSecurityHandlers;
import java.util.List;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;

/** Keep all other paths and methods on the platform's closed fallback when operations are off. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression(OpsRuntimeDisabledController.DISABLED)
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
class OpsRuntimeDisabledConfiguration {
  @Bean
  @Order(1)
  SecurityFilterChain opsDisabledReads(
      HttpSecurity http, JwtDecoder decoder, ProblemSecurityHandlers handlers) throws Exception {
    var paths = PathPatternRequestMatcher.withDefaults();
    http.securityMatcher(
        new OrRequestMatcher(
            paths.matcher(HttpMethod.GET, OpsRuntimeDisabledController.INVENTORY),
            paths.matcher(HttpMethod.GET, OpsRuntimeDisabledController.BACKUPS)));
    return AurigaWebSecurity.build(http, decoder, handlers, List.of(), request -> false);
  }
}
