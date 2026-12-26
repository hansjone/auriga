package auriga.ops.runtime;

import static org.junit.jupiter.api.Assertions.*;

import java.net.URI;
import java.net.http.*;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.*;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.*;
import org.springframework.core.annotation.Order;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.test.annotation.DirtiesContext;
import tools.jackson.databind.json.JsonMapper;

/**
 * Exercise the combined platform's closed fallback with runtime operations left at their default.
 */
@SpringBootTest(
    classes = OpsRuntimeDisabledHttpTest.App.class,
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = {
      "auriga.platform.combined=true",
      "auriga.services.ops.enabled=true",
      "auriga.grpc.server.enabled=false",
      "auriga.logging.json=false",
      "server.address=127.0.0.1",
      "spring.autoconfigure.exclude=org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration,org.springframework.boot.flyway.autoconfigure.FlywayAutoConfiguration,auriga.common.autoconfigure.AurigaPersistenceAutoConfiguration,auriga.common.autoconfigure.AurigaEventsAutoConfiguration"
    })
@DirtiesContext
class OpsRuntimeDisabledHttpTest {
  @Value("${local.server.port}")
  int port;

  @Autowired ApplicationContext context;

  @EnableAutoConfiguration
  @ComponentScan(basePackages = {"auriga.ops.runtime", "auriga.ops.backup"})
  static class App {
    @Bean
    JwtDecoder decoder() {
      return new OpsRuntimeHttpTest.App().decoder();
    }

    @Bean
    @Order(100)
    SecurityFilterChain fallback(HttpSecurity http) throws Exception {
      return http.authorizeHttpRequests(a -> a.anyRequest().denyAll())
          .csrf(AbstractHttpConfigurer::disable)
          .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
          .build();
    }
  }

  HttpResponse<String> request(String method, String path, String token) throws Exception {
    var builder =
        HttpRequest.newBuilder(
            URI.create("http://127.0.0.1:" + port + "/api/workspace/v1/admin/ops/" + path));
    if (token != null) builder.header("Authorization", "Bearer " + token);
    if (path.endsWith("/download"))
      builder.header("Content-Type", "application/x-www-form-urlencoded");
    builder.method(method, HttpRequest.BodyPublishers.noBody());
    try (var client = HttpClient.newHttpClient()) {
      return client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }
  }

  @Test
  void onlyAuthorizedReadsReportDisabled() throws Exception {
    var mapper = JsonMapper.builder().build();
    for (var path : List.of("inventory", "backups")) {
      var response = request("GET", path, "admin");
      assertEquals(503, response.statusCode());
      assertTrue(
          response
              .headers()
              .firstValue("content-type")
              .orElseThrow()
              .startsWith("application/problem+json"));
      var problem = mapper.readTree(response.body());
      assertEquals("common.unavailable", problem.path("code").asString());
      assertEquals("ops.runtime_disabled", problem.at("/params/reason").asString());
      assertEquals(1, problem.path("params").size());
      assertEquals(401, request("GET", path, null).statusCode());
      for (var token : List.of("portal", "no-permission")) {
        var denied = request("GET", path, token);
        assertEquals(403, denied.statusCode());
        assertFalse(denied.body().contains("ops.runtime_disabled"));
      }
    }
    assertEquals(403, request("GET", "inventory", "backup-reader").statusCode());
    assertEquals(503, request("GET", "backups", "backup-reader").statusCode());
  }

  @Test
  void disabledReadsStayOutOfOtherConfigurations() {
    for (var env :
        List.of(
            new MockEnvironment(),
            new MockEnvironment()
                .withProperty("auriga.platform.combined", "true")
                .withProperty("auriga.services.ops.enabled", "false"),
            new MockEnvironment()
                .withProperty("auriga.platform.combined", "true")
                .withProperty("auriga.ops.runtime.enabled", "true"))) {
      var beans = new DefaultListableBeanFactory();
      var scanner = new ClassPathBeanDefinitionScanner(beans);
      scanner.setEnvironment(env);
      scanner.scan("auriga.ops.runtime");
      assertFalse(beans.containsBeanDefinition("opsRuntimeDisabledController"));
      assertFalse(beans.containsBeanDefinition("opsRuntimeDisabledConfiguration"));
    }
  }

  @Test
  void writesDownloadsAndRuntimeStoreStayOff() throws Exception {
    assertTrue(context.getBeansOfType(OpsRuntimeStore.class).isEmpty());
    assertTrue(context.getBeansOfType(OpsRuntimeService.class).isEmpty());
    assertTrue(context.getBeansOfType(auriga.ops.backup.OpsBackupService.class).isEmpty());
    assertEquals(403, request("POST", "backups", "admin").statusCode());
    assertEquals(403, request("PUT", "backups/plan", "admin").statusCode());
    var item = "backups/01900000-0000-7000-8000-000000000001";
    assertEquals(403, request("POST", item + "/tickets", "admin").statusCode());
    assertEquals(403, request("POST", item + "/download", "admin").statusCode());
    assertEquals(403, request("DELETE", item, "admin").statusCode());
    assertEquals(403, request("GET", "backups/other", "admin").statusCode());
    assertEquals(403, request("GET", "inventory/other", "admin").statusCode());
  }
}
