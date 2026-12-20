package auriga.workspace.config;

import auriga.common.persistence.TenantTransactionManager;
import auriga.workspace.persistence.WorkspaceStore;
import java.time.Clock;
import javax.sql.DataSource;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;

/** Cloud grants share the combined platform, with no node listener or scheduler. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(
    name = {"auriga.platform.combined", "auriga.services.workspace.enabled"},
    havingValue = "true")
public class WorkspaceRuntimeConfiguration {
  @Bean
  @ConditionalOnMissingBean(Clock.class)
  Clock workspaceClock() {
    return Clock.systemUTC();
  }

  @Bean
  WorkspaceStore workspaceStore(
      @Qualifier("workspaceDataSource") DataSource ds,
      @Qualifier("workspaceTransactionManager") TenantTransactionManager manager) {
    return new WorkspaceStore(new JdbcTemplate(ds), manager);
  }
}
