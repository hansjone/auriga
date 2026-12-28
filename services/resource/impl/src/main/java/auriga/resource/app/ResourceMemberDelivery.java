package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.json;
import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.events.EventPublisher;
import auriga.common.security.*;
import auriga.resource.persistence.*;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Published member artifacts and the tenant's signed revocation list. */
public final class ResourceMemberDelivery {
  private final ResourceStore resources;
  private final ResourceWorkflowStore db;
  private final ResourceAccess access;
  private final ResourceWorkflow workflow;
  private final Supplier<ResourceSigning> signing;
  private final EventPublisher events;
  private final Clock clock;

  public ResourceMemberDelivery(
      ResourceStore resources,
      ResourceWorkflowStore db,
      ResourceAccess access,
      ResourceWorkflow workflow,
      Supplier<ResourceSigning> signing,
      EventPublisher events,
      Clock clock) {
    this.resources = resources;
    this.db = db;
    this.access = access;
    this.workflow = workflow;
    this.signing = signing;
    this.events = events;
    this.clock = clock;
  }

  ObjectNode revocations() {
    db.lock("revocations");
    var old = db.revocations();
    var now = clock.instant();
    if (old != null
        && !db.needsRevocationSignature()
        && Instant.parse(old.path("expiresAt").asString()).isAfter(now.plusSeconds(43200)))
      return old;
    long revision = old == null ? 1 : old.path("revision").asLong() + 1;
    if (revision > ResourceOperations.MAX) throw new AurigaException(CommonErrors.CONFLICT);
    var issuedAt = ResourceSigning.issuedAt(now);
    var out =
        JSON.createObjectNode()
            .put("schemaVersion", 1)
            .put("tenantId", TenantContext.require().toString())
            .put("revision", revision)
            .put("issuedAt", ResourceSigning.time(issuedAt))
            .put("expiresAt", ResourceSigning.time(issuedAt.plusSeconds(86400)));
    out.set("revokedKids", old == null ? JSON.createArrayNode() : old.get("revokedKids"));
    out.set("revokedArtifacts", old == null ? JSON.createArrayNode() : old.get("revokedArtifacts"));
    out = signing.get().sign(out, true);
    db.saveRevocations(out);
    new auriga.common.audit.OutboxAuditLogger(events)
        .record(
            auriga.common.audit.AuditEntry.builder("resource.revocations.renew")
                .target("resource", TenantContext.require().toString())
                .actor(auriga.common.audit.AuditEntry.Actor.SYSTEM)
                .build());
    return out;
  }

  private JsonNode activeEnvelope(UUID p, UUID v, Map<String, Object> row) {
    ResourceWorkflow.requireState(row, "published");
    var envelope = json(row, "envelope");
    if (envelope.isNull()) throw new AurigaException(CommonErrors.CONFLICT);
    if (workflow.revoked(envelope)) throw new AurigaException(CommonErrors.CONFLICT);
    if (Instant.parse(envelope.path("notAfter").asString())
        .isBefore(clock.instant().plusSeconds(21600))) {
      envelope =
          workflow.envelope(TenantContext.require(), p, v, row, number(row, "release_sequence"));
      if (workflow.revoked(envelope)) throw new AurigaException(CommonErrors.CONFLICT);
      db.update(
          "UPDATE resource.resource_version SET envelope=CAST(:body AS jsonb) WHERE tenant_id=:tenant AND id=:id",
          db.args("id", v, "body", envelope.toString()));
      new auriga.common.audit.OutboxAuditLogger(events)
          .record(
              auriga.common.audit.AuditEntry.builder("resource.version.renew")
                  .target("resource", v.toString())
                  .actor(auriga.common.audit.AuditEntry.Actor.SYSTEM)
                  .build());
    }
    return envelope;
  }

  JsonNode memberEnvelope(ResourceAccess.Reader reader, UUID p, UUID v) {
    var pack = workflow.pkg(reader, p, false, false);
    var row = db.version(p, v);
    long high =
        number(
            db.row(
                "SELECT release_high_water FROM resource.resource_package WHERE tenant_id=:tenant AND id=:id",
                db.args("id", p)),
            "release_high_water");
    if (!pack.getEnabled()
        || row.get("release_sequence") == null
        || number(row, "release_sequence") != high)
      throw new AurigaException(CommonErrors.NOT_FOUND);
    return activeEnvelope(p, v, row);
  }

  public JsonNode revocationDocument(AurigaPrincipal actor) {
    access.resolve(actor);
    return resources.write(this::revocations);
  }
}
