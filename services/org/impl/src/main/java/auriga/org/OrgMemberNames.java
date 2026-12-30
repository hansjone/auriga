package auriga.org;

import auriga.org.api.MemberNames;
import java.util.*;
import java.util.stream.Collectors;

final class OrgMemberNames implements MemberNames {
  private final OrgStore store;

  OrgMemberNames(OrgStore store) {
    this.store = store;
  }

  @Override
  public Set<UUID> matching(String fragment) {
    return store.tx(
        () ->
            Set.copyOf(
                store
                    .jdbc()
                    .queryForList(
                        "SELECT id FROM member WHERE tenant_id=? AND strpos(lower(display_name), lower(?))>0",
                        UUID.class,
                        store.tenantId(),
                        fragment)));
  }

  @Override
  public Map<String, String> byId(Set<UUID> ids) {
    if (ids.isEmpty()) return Map.of();
    return store.tx(
        () -> {
          var names = new HashMap<String, String>();
          store
              .jdbc()
              .query(
                  "SELECT id,display_name FROM member WHERE tenant_id=? AND id=ANY(string_to_array(?, ',')::uuid[])",
                  rs -> {
                    names.put(rs.getString(1), rs.getString(2));
                  },
                  store.tenantId(),
                  ids.stream().map(UUID::toString).collect(Collectors.joining(",")));
          return names;
        });
  }
}
