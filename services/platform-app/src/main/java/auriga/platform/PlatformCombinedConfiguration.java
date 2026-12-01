package auriga.platform;

import auriga.common.audit.AuditLogger;
import auriga.common.audit.OutboxAuditLogger;
import auriga.common.events.EventPublisher;
import auriga.common.events.EventSchemas;
import auriga.common.events.EventTransport;
import auriga.common.events.NatsEvents;
import auriga.common.events.OutboxEventPublisher;
import auriga.common.events.OutboxForwarder;
import auriga.common.observability.EventMetrics;
import auriga.common.persistence.CommonMigrations;
import auriga.common.persistence.TenantTransactionManager;
import com.zaxxer.hikari.HikariDataSource;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.nats.client.Connection;
import java.time.Clock;
import java.time.Duration;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.core.annotation.Order;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import tools.jackson.databind.json.JsonMapper;

/**
 * Multi-schema assembly for M1 single-process deploy: separate DataSources / outboxes for iam and
 * org. Enable with {@code auriga.platform.combined=true}.
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(prefix = "auriga.platform", name = "combined", havingValue = "true")
public class PlatformCombinedConfiguration {

  /** Real UTC time for every module: expiry, idle reclaim and alarms all depend on it. */
  @Bean
  @Primary
  Clock clock() {
    return Clock.systemUTC();
  }

  private static final int DEFAULT_IAM_POOL_MAX_SIZE = 16;
  private static final int DEFAULT_ORG_POOL_MAX_SIZE = 12;
  private static final long DEFAULT_CONNECTION_TIMEOUT_MS = 5_000L;
  private static final String RUNTIME_CONNECTION_INIT_SQL =
      "SET lock_timeout = '5s'; SET statement_timeout = '15s'";

  @Bean(name = "iamDataSource", destroyMethod = "close")
  DataSource iamDataSource(Environment env) {
    String url = env.getRequiredProperty("auriga.platform.iam.jdbc-url");
    String user = env.getRequiredProperty("auriga.platform.iam.username");
    String password = env.getProperty("auriga.platform.iam.password", "");
    try (var migration =
        dataSource(url, user, password, 2, 30_000L, null, "auriga-iam-migration")) {
      migrateSchema("iam", migration, "classpath:db/iam");
    }
    return dataSource(
        url,
        user,
        password,
        poolSize(env, "auriga.platform.iam.pool-max-size", DEFAULT_IAM_POOL_MAX_SIZE),
        connectionTimeoutMs(
            env, "auriga.platform.iam.pool-connection-timeout-ms", DEFAULT_CONNECTION_TIMEOUT_MS),
        RUNTIME_CONNECTION_INIT_SQL,
        "auriga-" + user);
  }

  @Bean(name = "orgDataSource", destroyMethod = "close")
  DataSource orgDataSource(Environment env) {
    String url = env.getRequiredProperty("auriga.platform.org.jdbc-url");
    String user = env.getRequiredProperty("auriga.platform.org.username");
    String password = env.getProperty("auriga.platform.org.password", "");
    try (var migration =
        dataSource(url, user, password, 2, 30_000L, null, "auriga-org-migration")) {
      migrateSchema("org", migration, "classpath:db/org");
    }
    return dataSource(
        url,
        user,
        password,
        poolSize(env, "auriga.platform.org.pool-max-size", DEFAULT_ORG_POOL_MAX_SIZE),
        connectionTimeoutMs(
            env, "auriga.platform.org.pool-connection-timeout-ms", DEFAULT_CONNECTION_TIMEOUT_MS),
        RUNTIME_CONNECTION_INIT_SQL,
        "auriga-" + user);
  }

  private static int poolSize(Environment env, String key, int fallback) {
    int configured = env.getProperty(key, Integer.class, fallback);
    return Math.max(2, configured);
  }

  private static long connectionTimeoutMs(Environment env, String key, long fallback) {
    long configured = env.getProperty(key, Long.class, fallback);
    return Math.max(1_000L, configured);
  }

  private static HikariDataSource dataSource(
      String url,
      String user,
      String password,
      int maxPoolSize,
      long connectionTimeoutMs,
      String connectionInitSql,
      String poolName) {
    HikariDataSource ds = new HikariDataSource();
    ds.setJdbcUrl(url);
    ds.setUsername(user);
    ds.setPassword(password);
    ds.setMaximumPoolSize(maxPoolSize);
    ds.setConnectionTimeout(connectionTimeoutMs);
    if (connectionInitSql != null && !connectionInitSql.isBlank()) {
      ds.setConnectionInitSql(connectionInitSql);
    }
    ds.setPoolName(poolName);
    return ds;
  }

  /** 包内可见：单测覆盖 N-1 {@code *:future}。 */
  static void migrateSchema(String schema, DataSource ds, String locations) {
    CommonMigrations.migrate(ds, schema);
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(ds)
                .schemas(schema)
                .defaultSchema(schema)
                .locations(locations)
                .ignoreMigrationPatterns(CommonMigrations.IGNORE_FUTURE_MIGRATIONS)
                .load())
        .migrate();
  }

  @Bean
  @Primary
  TenantTransactionManager iamTransactionManager(@Qualifier("iamDataSource") DataSource ds) {
    return new TenantTransactionManager(ds);
  }

  @Bean(name = "orgTransactionManager")
  TenantTransactionManager orgTransactionManager(@Qualifier("orgDataSource") DataSource ds) {
    return new TenantTransactionManager(ds);
  }

  @Bean
  @Primary
  EventMetrics aurigaEventMetrics(ObjectProvider<MeterRegistry> registry) {
    return new EventMetrics(registry.getIfAvailable(SimpleMeterRegistry::new), "platform");
  }

  @Bean(destroyMethod = "close")
  @ConditionalOnExpression("'${auriga.events.nats-url:}' != ''")
  Connection aurigaNatsConnection(Environment env) throws Exception {
    String url = env.getRequiredProperty("auriga.events.nats-url");
    String creds = env.getProperty("auriga.events.nats-creds-file", "");
    if (creds != null && creds.isBlank()) {
      creds = null;
    }
    Connection connection =
        io.nats.client.Nats.connect(NatsEvents.options(url, "auriga-platform", creds, null, false));
    if (env.getProperty("auriga.events.ensure-streams", Boolean.class, true)) {
      NatsEvents.ensureStreams(
          connection,
          env.getProperty("auriga.events.duplicate-window", Duration.class, Duration.ofHours(1)));
    }
    return connection;
  }

  @Bean
  @ConditionalOnExpression("'${auriga.events.nats-url:}' != ''")
  EventTransport aurigaEventTransport(Connection connection) {
    return NatsEvents.transport(connection);
  }

  @Bean(name = "iamOutboxForwarder")
  @ConditionalOnExpression("'${auriga.events.nats-url:}' != ''")
  OutboxForwarder iamOutboxForwarder(
      @Qualifier("iamDataSource") DataSource ds,
      EventTransport transport,
      EventMetrics metrics,
      Clock clock,
      Environment env) {
    return new OutboxForwarder(
        ds,
        "iam",
        transport,
        metrics,
        clock,
        new OutboxForwarder.Settings(
            env.getProperty("auriga.events.batch-size", Integer.class, 100),
            env.getProperty("auriga.events.poll-interval", Duration.class, Duration.ofMillis(500)),
            env.getProperty("auriga.events.base-backoff", Duration.class, Duration.ofSeconds(1)),
            env.getProperty("auriga.events.max-backoff", Duration.class, Duration.ofMinutes(5)),
            env.getProperty("auriga.events.retention", Duration.class, Duration.ofDays(7))));
  }

  @Bean(name = "orgOutboxForwarder")
  @ConditionalOnExpression("'${auriga.events.nats-url:}' != ''")
  OutboxForwarder orgOutboxForwarder(
      @Qualifier("orgDataSource") DataSource ds,
      EventTransport transport,
      EventMetrics metrics,
      Clock clock,
      Environment env) {
    return new OutboxForwarder(
        ds,
        "org",
        transport,
        metrics,
        clock,
        new OutboxForwarder.Settings(
            env.getProperty("auriga.events.batch-size", Integer.class, 100),
            env.getProperty("auriga.events.poll-interval", Duration.class, Duration.ofMillis(500)),
            env.getProperty("auriga.events.base-backoff", Duration.class, Duration.ofSeconds(1)),
            env.getProperty("auriga.events.max-backoff", Duration.class, Duration.ofMinutes(5)),
            env.getProperty("auriga.events.retention", Duration.class, Duration.ofDays(7))));
  }

  @Bean(name = "iamEventPublisher")
  @Primary
  EventPublisher iamEventPublisher(
      @Qualifier("iamDataSource") DataSource ds,
      Clock clock,
      Environment env,
      ObjectProvider<OutboxForwarder> forwarders) {
    boolean validate = env.getProperty("auriga.events.validate-schemas", Boolean.class, true);
    return new OutboxEventPublisher(
        new JdbcTemplate(ds),
        "iam",
        "iam",
        validate ? new EventSchemas() : null,
        JsonMapper.builder().build(),
        clock,
        wakeForwarders(forwarders));
  }

  private static Runnable wakeForwarders(ObjectProvider<OutboxForwarder> forwarders) {
    return () -> {
      for (OutboxForwarder f : forwarders) {
        f.wakeUp();
      }
    };
  }

  @Bean(name = "orgEventPublisher")
  EventPublisher orgEventPublisher(
      @Qualifier("orgDataSource") DataSource ds,
      Clock clock,
      Environment env,
      ObjectProvider<OutboxForwarder> forwarders) {
    boolean validate = env.getProperty("auriga.events.validate-schemas", Boolean.class, true);
    return new OutboxEventPublisher(
        new JdbcTemplate(ds),
        "org",
        "org",
        validate ? new EventSchemas() : null,
        JsonMapper.builder().build(),
        clock,
        wakeForwarders(forwarders));
  }

  @Bean
  @Primary
  AuditLogger auditLogger(@Qualifier("iamEventPublisher") EventPublisher iamEvents) {
    return new OutboxAuditLogger(iamEvents);
  }

  @Bean
  @Order(50)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  SecurityFilterChain platformOpsChain(HttpSecurity http) throws Exception {
    http.securityMatcher("/actuator/health", "/actuator/health/**", "/error")
        .authorizeHttpRequests(a -> a.anyRequest().permitAll())
        .csrf(AbstractHttpConfigurer::disable)
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS));
    return http.build();
  }

  /** Lowest priority: reject anything not matched by iam/org/oauth/ops chains. */
  @Bean
  @Order(100)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  SecurityFilterChain platformDenyAllChain(HttpSecurity http) throws Exception {
    http.authorizeHttpRequests(a -> a.anyRequest().denyAll())
        .csrf(AbstractHttpConfigurer::disable)
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS));
    return http.build();
  }
}
