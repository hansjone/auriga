package auriga.workspace.persistence;

import auriga.common.context.TenantContext;
import auriga.common.persistence.TenantTransactionManager;
import java.util.function.Supplier;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

/** Only parameterized SQL; every unit of work binds RLS with the common transaction manager. */
public final class WorkspaceStore {
  public final JdbcTemplate jdbc;
  private final TransactionTemplate tx;

  public WorkspaceStore(JdbcTemplate jdbc, TenantTransactionManager manager) {
    this.jdbc = jdbc;
    tx = new TransactionTemplate(manager);
  }

  public <T> T tx(Supplier<T> op) {
    TenantContext.require();
    TenantTransactionManager.verifyTransactionTenant();
    return tx.execute(s -> op.get());
  }
}
