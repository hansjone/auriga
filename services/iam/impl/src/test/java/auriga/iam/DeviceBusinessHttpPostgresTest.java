package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import auriga.common.error.*;
import auriga.common.security.*;
import auriga.testsupport.PostgresExtension;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.BearerTokenAuthenticationToken;
import org.springframework.security.oauth2.server.resource.web.authentication.BearerTokenAuthenticationFilter;
import org.springframework.security.web.context.NullSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextHolderFilter;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.core.type.TypeReference;

@ExtendWith(PostgresExtension.class)
class DeviceBusinessHttpPostgresTest {
  @Test
  void heldBearerRequiresCurrentAuthorityOnBothMemberLists() throws Exception {
    UacFlowPostgresTest.migrate();
    var store = UacFlowPostgresTest.store;
    try (var f = new UacFlowPostgresTest.Fixture("token-verify", 1)) {
      var api = new UacFlowPostgresTest.NativeApi(f);
      api.connect();
      var config = new IamRuntimeConfiguration();
      var security =
          config.iamBusinessDeviceRequests(
              config.iamBusinessDeviceAccess(store, f.sessions, api.tokens, null));
      var bearer =
          new BearerTokenAuthenticationFilter(
              (AuthenticationManager)
                  authentication -> {
                    String raw = ((BearerTokenAuthenticationToken) authentication).getToken();
                    var claims =
                        Json.MAPPER.convertValue(
                            api.tokens.verify(raw), new TypeReference<Map<String, Object>>() {});
                    var jwt =
                        Jwt.withTokenValue(raw)
                            .header("alg", "ES256")
                            .claims(value -> value.putAll(claims))
                            .issuedAt(
                                Instant.ofEpochSecond(((Number) claims.get("iat")).longValue()))
                            .expiresAt(
                                Instant.ofEpochSecond(((Number) claims.get("exp")).longValue()))
                            .build();
                    return new AurigaAuthentication(AccessTokenVerifier.toPrincipal(jwt));
                  });
      var mvc =
          MockMvcBuilders.standaloneSetup(
                  new IamMeController(store, f.sessions, null, null, null, f.time, api.tokens))
              .addFilters(
                  new SecurityContextHolderFilter(new NullSecurityContextRepository()),
                  bearer,
                  new PrincipalBindingFilter())
              .addInterceptors(security)
              .setControllerAdvice(
                  new ProblemExceptionHandler(
                      new Problems(new ErrorMessages(List.of(), Locale.ENGLISH))))
              .build();
      String held = api.access;
      lists(mvc, held, 200);
      api.outage("token-verify", 503);
      lists(mvc, held, 503);
      api.identity("device-session", held, 503);
      f.verifyStatus.set(200);
      f.departmentStatus.set(200);
      f.time.advance(300);
      f.run();
      lists(mvc, held, 200);
      f.call(
          () -> {
            f.sessions.revokeOne(f.session(api.sid), "security");
            return null;
          });
      lists(mvc, held, 403);
    }
  }

  private static void lists(MockMvc mvc, String bearer, int expected) throws Exception {
    for (String route : List.of("sessions", "identities")) {
      var response =
          mvc.perform(get("/api/iam/v1/me/" + route).header("Authorization", "Bearer " + bearer))
              .andReturn()
              .getResponse();
      assertNull(SecurityContextHolder.getContext().getAuthentication());
      assertEquals(expected, response.getStatus(), route);
      if (expected == 200)
        assertTrue(Json.read(response.getContentAsString()).path("items").isArray());
    }
  }
}
