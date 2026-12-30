package auriga.org.api;

import java.util.*;

/** Current tenant's display names. Requires org.members.read. */
public interface MemberNames {
  Set<UUID> matching(String fragment);

  Map<String, String> byId(Set<UUID> ids);
}
