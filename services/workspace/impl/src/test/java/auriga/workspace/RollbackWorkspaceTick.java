package auriga.workspace;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.events.EventPublisher;
import auriga.workspace.api.SharedDshAuthority;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.persistence.WorkspaceStore;
import java.lang.reflect.Proxy;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Path;
import java.time.Clock;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Exercise the separately compiled schema-floor Workspace implementation on the populated DB. */
final class RollbackWorkspaceTick {
  private RollbackWorkspaceTick() {}

  static void run(
      String directory,
      WorkspaceStore store,
      SharedDshAuthority.Inputs authority,
      Clock clock,
      UUID node,
      UUID session,
      UUID actor,
      UUID member,
      long revision,
      boolean ready) {
    try (var baseline = new Baseline(Path.of(directory).toRealPath().toUri().toURL())) {
      var placementsClass = baseline.loadClass("auriga.workspace.app.SharedDshPlacements");
      var probeClass = baseline.loadClass("auriga.workspace.app.SharedDshPlacements$EntryProbe");
      var probe =
          Proxy.newProxyInstance(
              baseline,
              new Class<?>[] {probeClass},
              (p, m, a) -> {
                throw new AssertionError("The old recovery job attempted a new entry probe");
              });
      var placements =
          placementsClass
              .getConstructor(
                  WorkspaceStore.class, SharedDshAuthority.Inputs.class, probeClass, Clock.class)
              .newInstance(store, authority, probe, clock);
      var workspaceClass = baseline.loadClass("auriga.workspace.app.WorkspaceService");
      var templatesClass = baseline.loadClass("auriga.workspace.app.WorkspaceTemplates");
      var cryptoClass = baseline.loadClass("auriga.workspace.domain.WorkspaceCrypto");
      var workspace =
          workspaceClass
              .getConstructor(
                  WorkspaceStore.class,
                  WorkspaceInputs.class,
                  templatesClass,
                  cryptoClass,
                  EventPublisher.class,
                  Clock.class)
              .newInstance(
                  store,
                  mock(WorkspaceInputs.class),
                  templatesClass.getConstructor(List.class).newInstance(List.of()),
                  cryptoClass.getConstructor(byte[].class).newInstance(new byte[32]),
                  mock(EventPublisher.class),
                  clock);
      workspaceClass.getMethod("sharedPlacements", placementsClass).invoke(workspace, placements);
      // Also invoke directly because the scheduler handles and logs subsystem exceptions.
      placementsClass.getMethod("recover").invoke(placements);
      workspaceClass.getMethod("tickTenant").invoke(workspace);
      if (ready) {
        store.tx(
            () ->
                store.jdbc.update(
                    "INSERT INTO shared_dsh_entitlement(tenant_id,member_id,granted) VALUES(?,?,true) ON CONFLICT(tenant_id,member_id) DO UPDATE SET granted=true",
                    store.tenant(),
                    member));
        var write =
            placementsClass.getMethod(
                "switchMode",
                UUID.class,
                UUID.class,
                UUID.class,
                String.class,
                long.class,
                String.class,
                String.class);
        var rejected =
            assertThrows(
                java.lang.reflect.InvocationTargetException.class,
                () ->
                    write.invoke(
                        placements,
                        actor,
                        session,
                        member,
                        "dedicated",
                        revision,
                        UUID.randomUUID().toString(),
                        "rollback attempt on reserved placement"));
        Throwable cause = rejected;
        while (cause.getCause() != null) cause = cause.getCause();
        assertInstanceOf(org.postgresql.util.PSQLException.class, cause);
        var sql = (org.postgresql.util.PSQLException) cause;
        assertEquals("23505", sql.getSQLState());
        assertEquals("shared_dsh_one_operation", sql.getServerErrorMessage().getConstraint());
      }
      var deliveriesClass = baseline.loadClass("auriga.workspace.app.NodeDeliveries");
      var deliveries =
          deliveriesClass
              .getConstructor(WorkspaceStore.class, Clock.class)
              .newInstance(store, clock);
      var claim = deliveriesClass.getMethod("claim", UUID.class, UUID.class, Set.class);
      var sent =
          store.tx(
              () -> {
                try {
                  return (List<?>) claim.invoke(deliveries, node, session, Set.of());
                } catch (ReflectiveOperationException e) {
                  throw new IllegalStateException(e);
                }
              });
      assertTrue(sent.isEmpty(), "Old Workspace dispatched a post-switch delete");
    } catch (java.io.IOException | ReflectiveOperationException e) {
      throw new IllegalStateException("Cannot exercise the compiled schema compatibility floor", e);
    }
  }

  /**
   * Share tenant transactions, APIs and dependencies; load the old implementation, including nested
   * classes.
   */
  private static final class Baseline extends URLClassLoader {
    Baseline(URL classes) {
      super(new URL[] {classes}, RollbackWorkspaceTick.class.getClassLoader());
    }

    @Override
    protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
      if (!(name.startsWith("auriga.workspace.app.")
          || name.startsWith("auriga.workspace.domain."))) return super.loadClass(name, resolve);
      synchronized (getClassLoadingLock(name)) {
        Class<?> type = findLoadedClass(name);
        if (type == null) type = findClass(name);
        if (resolve) resolveClass(type);
        return type;
      }
    }
  }
}
