package auriga.workspace;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.common.persistence.*;
import auriga.contracts.node.v1.*;
import auriga.testsupport.PostgresExtension;
import auriga.workspace.api.SharedDshAuthority;
import auriga.workspace.app.*;
import auriga.workspace.persistence.WorkspaceStore;
import java.time.Clock;
import java.util.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.jdbc.core.JdbcTemplate;

/** Populate the V25 state before running the production V26 migration with the real owner role. */
@ExtendWith(PostgresExtension.class)
class SharedDshLegacyUpgradePostgresTest {
  @Test
  void failedV25LegacyMoveStaysTerminalAndPreservesSourceAfterUpgrade() {
    var roles =
        PostgresExtension.serviceRoles(getClass(), "workspace_owner", "workspace_app", "workspace");
    var config =
        Flyway.configure()
            .dataSource(roles.owner().dataSource())
            .schemas("workspace")
            .defaultSchema("workspace")
            .locations("classpath:db/workspace");
    CommonMigrations.migrate(roles.owner().dataSource(), "workspace");
    CommonMigrations.serviceFlyway(config.target("25").load()).migrate();
    var store =
        new WorkspaceStore(
            new JdbcTemplate(roles.runtime().dataSource()),
            new TenantTransactionManager(roles.runtime().dataSource()));
    UUID tenant = UUID.randomUUID(),
        member = UUID.randomUUID(),
        legacy = UUID.randomUUID(),
        node = UUID.randomUUID(),
        pool = UUID.randomUUID(),
        placement = UUID.randomUUID(),
        op = UUID.randomUUID(),
        plan = UUID.randomUUID(),
        actor = UUID.randomUUID(),
        session = UUID.randomUUID();
    var digest = "sha256:" + "a".repeat(64);
    var original =
        SharedDshBinding.newBuilder()
            .setTenantId(tenant.toString())
            .setMemberId(member.toString())
            .setPlacementId(placement.toString())
            .setPhysicalInstanceId(legacy.toString())
            .setEpoch(1)
            .setRevision(1)
            .setMode(DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED)
            .build();
    var prepared =
        original.toBuilder()
            .setPhysicalInstanceId(pool.toString())
            .setMode(DshInstanceMode.DSH_INSTANCE_MODE_SHARED)
            .setEpoch(2)
            .setRevision(2)
            .build();
    var spec =
        InstanceSpec.newBuilder()
            .setTenantId(tenant.toString())
            .setOwnerId(member.toString())
            .setInstanceId(legacy.toString())
            .setGeneration(2)
            .setDesired(DesiredState.DESIRED_STATE_STOPPED)
            .build();
    store.register(tenant, "tenant", tenant);
    TenantContext.run(
        tenant,
        () ->
            store.tx(
                () -> {
                  var db = store.jdbc;
                  db.update(
                      "INSERT INTO node(id,tenant_id,name,hostname,os,arch,agent_version,sealing_key,certificate_serial,certificate_expires_at,joined_at,schedulable) VALUES(?,?,'node','node.example','linux','amd64','v25',?,?,now()+interval '1 day',now(),true)",
                      node,
                      tenant,
                      new byte[32],
                      node.toString());
                  db.update(
                      """
          INSERT INTO instance(id,tenant_id,owner_id,name,spec,generation,token_hash,token_encrypted,last_activity_at,created_at,updated_at,
              node_id,shared_rebuild_hold,phase,observed_generation)
          VALUES(?,?,?,'legacy',?,2,?,?,now(),now(),now(),?,true,'stopped',2)
          """,
                      legacy,
                      tenant,
                      member,
                      spec.toByteArray(),
                      new byte[32],
                      new byte[32],
                      node);
                  db.update(
                      "INSERT INTO shared_dsh_pool(id,tenant_id,mode,authorization_digest,state) VALUES(?,?,'shared',?,'ready')",
                      pool,
                      tenant,
                      digest);
                  db.update(
                      """
          INSERT INTO shared_dsh_placement(id,tenant_id,member_id,pool_id,mode,state,epoch,revision,auth_generation)
          VALUES(?,?,?,?,'shared','unavailable',3,3,3)
          """,
                      placement,
                      tenant,
                      member,
                      pool);
                  db.update(
                      """
          INSERT INTO shared_dsh_operation(id,tenant_id,placement_id,actor_id,idempotency_key,fingerprint,source_binding,target_pool,target_mode,
             state,action,action_started_at,intent,purpose,source_stopped,sessions_discarded,failure_code)
          VALUES(?,?,?,?,'old','switch',?,?,'shared','failed','prepare-empty',1,?,'maintenance',true,true,'revoked')
          """,
                      op,
                      tenant,
                      placement,
                      actor,
                      original.toByteArray(),
                      pool,
                      auriga.workspace.domain.SharedDshPolicy.intent(
                              placement.toString(), prepared, "prepare-empty")
                          .toByteArray());
                  db.update(
                      "INSERT INTO shared_dsh_maintenance(tenant_id,member_id,continue_dedicated,state,operation_id,batch_id,legacy_instance_id) VALUES(?,?,false,'accepted',?,?,?)",
                      tenant,
                      member,
                      op,
                      plan,
                      legacy);
                  db.update(
                      "INSERT INTO shared_dsh_legacy_purge(tenant_id,operation_id,legacy_instance_id,node_id,stopped_generation,actor_id,requested_at) VALUES(?,?,?,?,2,?,1)",
                      tenant,
                      op,
                      legacy,
                      node,
                      actor);
                  String request =
                      WorkspaceService.JSON.writeValueAsString(
                          Map.of(
                              "members",
                              List.of(
                                  Map.of(
                                      "memberId",
                                      member,
                                      "legacyInstanceId",
                                      legacy,
                                      "targetMode",
                                      "shared")),
                              "reason",
                              "historical maintenance"));
                  return db.update(
                      "INSERT INTO shared_dsh_rebuild_plan(tenant_id,id,started,request) VALUES(?,?,true,?)",
                      tenant,
                      plan,
                      request);
                }));
    CommonMigrations.serviceFlyway(config.target("latest").load()).migrate();
    var inputs = mock(SharedDshAuthority.Inputs.class);
    when(inputs.authorizationSetDigest(tenant, member)).thenReturn(digest);
    when(inputs.resourceView(any()))
        .thenAnswer(
            inv ->
                SharedDshResourceView.newBuilder()
                    .setBinding(inv.getArgument(0, SharedDshBinding.class))
                    .setAuthorizationSetDigest(digest)
                    .setSchemaVersion(1)
                    .setSource("platform")
                    .build());
    var clock = Clock.systemUTC();
    var placements = new SharedDshPlacements(store, inputs, b -> true, clock);
    var admin = new SharedDshAdmin(store, placements, null, inputs, clock);
    TenantContext.run(
        tenant,
        () -> {
          var progress = admin.progress(plan);
          assertEquals("blocked", progress.body().get("state"));
          assertEquals("blocked", admin.plan(plan).body().get("state"));
          assertEquals(
              "blocked",
              ((List<Map<String, Object>>) admin.plans().body().get("items"))
                  .getFirst()
                  .get("state"));
          var failure = ((List<Map<String, Object>>) progress.body().get("members")).getFirst();
          assertEquals("failed", failure.get("state"));
          assertEquals("failed", failure.get("legacyPurgeState"));
          assertEquals("revoked", failure.get("failureCode"));
          var admission = placements.allocate(member, session);
          assertEquals("pending", admission.state());
          var b = admission.binding();
          assertTrue(
              placements.confirmInitial(
                  SharedDshRuntimeReceipt.newBuilder()
                      .setSchemaVersion(1)
                      .setOperationId(placement.toString())
                      .setBinding(b)
                      .setReceiptId(UUID.randomUUID().toString())
                      .setAction("prepare-empty")
                      .setOutcome("confirmed")
                      .setWorkspaceEmpty(true)
                      .setObservedAt(clock.instant().getEpochSecond())
                      .build()));
          assertNotNull(
              placements.switchMode(
                  actor,
                  session,
                  member,
                  "dedicated",
                  b.getRevision(),
                  "new-after-upgrade",
                  "new operation"));
          store.tx(
              () -> {
                var old = store.instance(legacy);
                assertEquals(false, old.get("deleted"));
                assertEquals(true, old.get("shared_rebuild_hold"));
                assertArrayEquals(spec.toByteArray(), (byte[]) old.get("spec"));
                assertEquals(
                    0,
                    store.jdbc.queryForObject(
                        "SELECT count(*) FROM workspace_job WHERE tenant_id=? AND instance_id=?",
                        Integer.class,
                        tenant,
                        legacy));
                return null;
              });
        });
  }
}
