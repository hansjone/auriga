package auriga.org;

import auriga.common.persistence.UuidV7;
import java.util.*;
import tools.jackson.databind.node.ObjectNode;

/** Maintain the union of direct membership and department rules under the group hierarchy lock. */
final class OrgDepartments {
  private final OrgStore store;
  private final OrgUserEvents events;
  private final OrgAudit audit;
  private final OrgService org;

  OrgDepartments(OrgService org, OrgUserEvents events, OrgAudit audit) {
    this.org = org;
    this.store = org.store();
    this.events = events;
    this.audit = audit;
  }

  void record(UUID provider, UUID account, String employee, long generation, String name) {
    if (generation <= 0 || name == null || name.isBlank() || name.length() > 1024) return;
    store.tx(
        () -> {
          store.lockGroupHierarchy();
          var tenant = store.tenantId();
          var db = store.jdbc();
          var binding =
              db.query(
                  """
          SELECT b.id FROM uac_employee_binding b
          JOIN member m ON m.tenant_id=b.tenant_id AND m.id=b.account_id
          WHERE b.tenant_id=? AND b.provider_id=? AND b.account_id=? AND b.employee=?
            AND b.department_generation<? AND m.status<>'offboarded' FOR UPDATE OF b
          """,
                  (rs, i) -> rs.getObject(1, UUID.class),
                  tenant,
                  provider,
                  account,
                  employee,
                  generation);
          if (binding.isEmpty()) return null;
          var department =
              db
                  .query(
                      "SELECT id FROM department WHERE tenant_id=? AND provider_id=? AND name=?",
                      (rs, i) -> rs.getObject(1, UUID.class),
                      tenant,
                      provider,
                      name.strip())
                  .stream()
                  .findFirst()
                  .orElseGet(
                      () -> {
                        UUID id = UuidV7.next();
                        db.update(
                            "INSERT INTO department (id,tenant_id,provider_id,name) VALUES (?,?,?,?)",
                            id,
                            tenant,
                            provider,
                            name.strip());
                        return id;
                      });
          db.update(
              "UPDATE uac_employee_binding SET department_id=?, department_generation=? WHERE tenant_id=? AND id=?",
              department,
              generation,
              tenant,
              binding.getFirst());
          reconcile(account, null);
          return null;
        });
  }

  ObjectNode list(UUID group) {
    return store.tx(
        () -> {
          org.getGroup(group);
          var items =
              store
                  .jdbc()
                  .query(
                      """
          SELECT d.id,d.name,d.provider_id,gd.id IS NOT NULL AS linked,count(m.id) AS members
          FROM department d
          LEFT JOIN group_department gd ON gd.tenant_id=d.tenant_id AND gd.department_id=d.id AND gd.group_id=?
          LEFT JOIN uac_employee_binding b ON b.tenant_id=d.tenant_id AND b.department_id=d.id
          LEFT JOIN member m ON m.tenant_id=b.tenant_id AND m.id=b.account_id AND m.status='active'
          WHERE d.tenant_id=? GROUP BY d.id,gd.id ORDER BY linked DESC,d.name,d.provider_id
          """,
                      (rs, i) ->
                          OrgJson.object(
                              "id",
                              rs.getString("id"),
                              "providerId",
                              rs.getString("provider_id"),
                              "name",
                              rs.getString("name"),
                              "memberCount",
                              rs.getInt("members"),
                              "linked",
                              rs.getBoolean("linked")),
                      group,
                      store.tenantId());
          return OrgJson.object("items", items);
        });
  }

  void change(UUID group, List<UUID> ids, boolean link, UUID actor) {
    OrgError.require(
        !ids.isEmpty() && ids.size() <= 200 && ids.stream().noneMatch(Objects::isNull),
        "invalid_argument",
        400);
    var tenant = store.tenantId();
    var db = store.jdbc();
    Set<UUID> affected = new LinkedHashSet<>();
    for (UUID id : new LinkedHashSet<>(ids)) {
      OrgError.require(
          Boolean.TRUE.equals(
              db.queryForObject(
                  "SELECT EXISTS(SELECT 1 FROM department WHERE tenant_id=? AND id=?)",
                  Boolean.class,
                  tenant,
                  id)),
          "not_found",
          404);
      int changed =
          link
              ? db.update(
                  "INSERT INTO group_department(id,tenant_id,group_id,department_id,created_by) VALUES (?,?,?,?,?) ON CONFLICT (tenant_id,group_id,department_id) DO NOTHING",
                  UuidV7.next(),
                  tenant,
                  group,
                  id,
                  actor)
              : db.update(
                  "DELETE FROM group_department WHERE tenant_id=? AND group_id=? AND department_id=?",
                  tenant,
                  group,
                  id);
      if (changed == 0) continue;
      audit.record(
          link ? "org.group.department.add" : "org.group.department.remove", "group", group, actor);
      affected.addAll(
          db.query(
              "SELECT account_id FROM uac_employee_binding WHERE tenant_id=? AND department_id=?",
              (rs, i) -> rs.getObject(1, UUID.class),
              tenant,
              id));
    }
    for (UUID account : affected) reconcile(account, actor);
  }

  private static final String MATCHES =
      """
      FROM group_department d
      JOIN uac_employee_binding b ON b.tenant_id=d.tenant_id AND b.department_id=d.department_id
      JOIN member m ON m.tenant_id=b.tenant_id AND m.id=b.account_id AND m.status='active'
      WHERE d.tenant_id=?
      """;

  // A disabled account has no automatic rows. Check the groups it would
  // regain before publishing events or enabling it.
  void checkEnable(UUID actor, UUID account) {
    var groups =
        store
            .jdbc()
            .query(
                """
      SELECT DISTINCT d.group_id FROM group_department d
      JOIN uac_employee_binding b ON b.tenant_id=d.tenant_id AND b.department_id=d.department_id
      WHERE d.tenant_id=? AND b.account_id=?
      """,
                (rs, i) -> rs.getObject(1, UUID.class),
                store.tenantId(),
                account);
    for (UUID group : groups) org.ensureGrantAllowed(actor, null, group);
  }

  boolean managed(UUID group, UUID account) {
    return Boolean.TRUE.equals(
        store
            .jdbc()
            .queryForObject(
                "SELECT EXISTS(SELECT 1 " + MATCHES + " AND d.group_id=? AND b.account_id=?)",
                Boolean.class,
                store.tenantId(),
                group,
                account));
  }

  void annotate(UUID group, ObjectNode page) {
    var ids = new ArrayList<UUID>();
    for (var row : page.path("items")) ids.add(UUID.fromString(row.path("id").asString()));
    if (ids.isEmpty()) return;
    var managed =
        new HashSet<>(
            OrgArrays.query(
                store.jdbc(),
                "SELECT b.account_id "
                    + MATCHES
                    + " AND d.group_id=? AND b.account_id=ANY(?::uuid[])",
                (rs, i) -> rs.getString(1),
                store.tenantId(),
                group,
                store.uuidArrayParam(ids)));
    for (var row : page.path("items")) {
      if (managed.contains(row.path("id").asString()))
        ((ObjectNode) row).put("viaDepartment", true);
    }
  }

  void reconcile(UUID account, UUID actor) {
    var tenant = store.tenantId();
    var db = store.jdbc();
    var desired =
        new LinkedHashSet<>(
            db.query(
                "SELECT d.group_id " + MATCHES + " AND b.account_id=?",
                (rs, i) -> rs.getObject(1, UUID.class),
                tenant,
                account));
    var current =
        db.query(
            "SELECT group_id,manual FROM group_member WHERE tenant_id=? AND account_id=?",
            (rs, i) -> Map.entry(rs.getObject(1, UUID.class), rs.getBoolean(2)),
            tenant,
            account);
    boolean changed = false;
    for (var entry : current) {
      if (desired.remove(entry.getKey()) || entry.getValue()) continue;
      db.update(
          "DELETE FROM group_member WHERE tenant_id=? AND account_id=? AND group_id=? AND NOT manual",
          tenant,
          account,
          entry.getKey());
      changed = true;
    }
    for (UUID group : desired) {
      db.update(
          "INSERT INTO group_member(id,tenant_id,group_id,account_id,manual) VALUES (?,?,?,?,false)",
          UuidV7.next(),
          tenant,
          group,
          account);
      changed = true;
    }
    if (changed) {
      var member = org.memberJson(account);
      events.updated(member, List.of("groupIds"), actor);
      events.permissionsChanged(account, org.roleKeysOf(account), actor);
    }
  }
}
