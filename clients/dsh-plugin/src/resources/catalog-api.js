import { resourceRequest } from './broker-transport.js';
import { desiredState, requireInstallation } from './selection-state.js';
/* global AbortSignal */
import { randomUUID } from 'node:crypto';
import { memberIdentity } from './member-api.js';
import { refuse } from './trust.js';
import { parseStrictJson, canonicalize } from './json.js';
import { requireSchema } from './schema.js';
import {
  diagnoseResource,
  resourceFailure,
  resourceStage,
} from './diagnostics.js';
/** @param {any} runtime */
export function catalogIdentity(runtime) {
  const r = memberIdentity(runtime);
  return { tenantId: r.tenantId, ownerId: r.ownerId, hostId: r.clientId };
}
/** @param {{runtime:any,current:()=>any,fetchImpl?:typeof fetch,supportsAutoInstall?:()=>boolean,policy?:{read:()=>boolean,write:(allowed:boolean)=>void}}} options */
export function catalogApi({
  runtime,
  current,
  fetchImpl: _fetchImpl,
  supportsAutoInstall,
  policy,
}) {
  const who = catalogIdentity(runtime),
    generation = runtime.catalogGeneration?.(),
    _origin = runtime.config.platformOrigin;
  let allowPersonalPlugins = policy?.read() ?? true;
  let policyCacheUnavailable = false;
  function check() {
    if (runtime.vault?.snapshot?.().resourceIsolationPending)
      refuse('resource.storage_unavailable');
    if (
      current() !== runtime ||
      runtime.catalogGeneration?.() !== generation ||
      canonicalize(catalogIdentity(runtime)) !== canonicalize(who)
    )
      refuse('common.unauthenticated');
  }
  /** @param {string} path @param {{method?:string,body?:any,etag?:string,key?:string,binary?:boolean,max?:number,form?:FormData,assertCurrent?:()=>Promise<void>,checkCurrent?:()=>void}} [options] */
  async function request(
    path,
    {
      method,
      body,
      etag,
      key,
      binary = false,
      max = 2097152,
      form,
      assertCurrent,
      checkCurrent,
    } = {},
  ) {
    if (
      !path.startsWith('/api/resource/v1/') ||
      /[%\\]/.test(path.split('?')[0]) ||
      path.includes('#') ||
      path.includes('//') ||
      path.split('/').some((p) => p === '..' || p === '.')
    )
      refuse('common.validation_failed');
    check();
    const httpMethod = method ?? (body === undefined && !form ? 'GET' : 'POST');
    const isGet = httpMethod === 'GET';
    const timeoutMs = binary ? 180000 : 30000;
    const maxAttempts = isGet && binary ? 3 : 1;
    let response;
    for (let attempt = 0; ; attempt++) {
      check();
      response = await resourceStage('platform', () =>
        resourceRequest(runtime, path, {
          check: checkCurrent
            ? () => {
                check();
                checkCurrent();
              }
            : check,
          assertCurrent,
          method: httpMethod,
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            accept: binary ? 'application/octet-stream' : 'application/json',
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            ...(isGet
              ? {}
              : {
                  'idempotency-key': key ?? randomUUID(),
                  'if-match': etag ?? '"0"',
                }),
          },
          body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
        }),
      );
      check();
      const retryableStatus =
        response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;
      if (response.ok || !retryableStatus || attempt + 1 >= maxAttempts) break;
      await response.body?.cancel();
      const retryAfterSec = Number(response.headers.get('retry-after'));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(5000, Math.round(retryAfterSec * 1000))
          : 300 * 3 ** attempt;
      await new Promise((r) => setTimeout(r, waitMs));
    }
    if (!response.ok) {
      await response.body?.cancel();
      refuse(
        {
          400: 'common.validation_failed',
          401: 'common.unauthenticated',
          403: 'common.forbidden',
          404: 'common.not_found',
          409: 'common.conflict',
          412: 'common.precondition_failed',
          429: 'common.rate_limited',
        }[/** @type {400} */ (response.status)] ?? 'common.unavailable',
      );
    }
    if (response.status === 204) {
      await response.body?.cancel();
      check();
      return {
        value: null,
        etag: response.headers.get('etag'),
        status: 204,
      };
    }
    if (
      !binary &&
      !response.headers.get('content-type')?.startsWith('application/json')
    ) {
      await response.body?.cancel();
      refuse('common.validation_failed');
    }
    const parts = [];
    let length = 0;
    if (!response.body) refuse('common.unavailable');
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((length += value.length) > max) {
          await reader.cancel();
          refuse('common.validation_failed');
        }
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    check();
    const bytes = Buffer.concat(parts);
    return {
      value: binary ? bytes : parseStrictJson(bytes, true),
      etag: response.headers.get('etag'),
      status: response.status,
    };
  }
  const base = '/api/resource/v1/catalog';
  return {
    who,
    check,
    request,
    /** @param {any} body */
    requestDesktopPlan: (body) =>
      request(base + '/member/desktop-plan', {
        body: {
          ...body,
          supportsAutoInstall: supportsAutoInstall?.() === true,
        },
      }),
    /** @param {any[]} items @param {()=>void} checkCurrent */
    async reportDesktopResults(items, checkCurrent) {
      const runId = randomUUID();
      for (let i = 0; i < items.length; i += 200) {
        checkCurrent();
        const { value } = await request(base + '/member/desktop-results', {
          body: { clientId: who.hostId, runId, items: items.slice(i, i + 200) },
          checkCurrent,
        });
        if (value?.accepted !== true) refuse('common.validation_failed');
      }
    },
    personalPluginsAllowed: () => allowPersonalPlugins,
    policyCacheUnavailable: () => policyCacheUnavailable,
    async list() {
      const rows = [];
      let cursor;
      let pagePolicy;
      const seen = new Set();
      for (let p = 0; p < 1000; p++) {
        const query = new URLSearchParams({
          limit: '200',
          ...(cursor ? { cursor } : {}),
        });
        const { value } = await request(
          base + '/member/installations?' + query,
        );
        requireSchema('UnifiedInstallationPage', value);
        if (
          pagePolicy !== undefined &&
          pagePolicy !== (value.allowPersonalPlugins ?? true)
        )
          refuse('common.conflict');
        pagePolicy = value.allowPersonalPlugins ?? true;
        for (const row of value.items) {
          requireInstallation(row);
          if (
            row.clientId !== who.hostId ||
            row.resource.identity.tenantId !== who.tenantId ||
            !['skill', 'plugin'].includes(row.resource.identity.kind) ||
            row.reportSource !== 'member' ||
            seen.has(row.resource.identity.packageId)
          )
            refuse('common.validation_failed');
          seen.add(row.resource.identity.packageId);
          rows.push(row);
        }
        if (!value.nextCursor) {
          check();
          try {
            policy?.write(pagePolicy);
            policyCacheUnavailable = false;
            allowPersonalPlugins = pagePolicy;
          } catch (error) {
            // A failed write must never lift a known restriction.
            allowPersonalPlugins = allowPersonalPlugins && pagePolicy;
            policyCacheUnavailable = true;
            diagnoseResource(error, 'policy_cache');
          }
          check();
          return rows;
        }
        if (value.nextCursor === cursor) refuse('common.validation_failed');
        cursor = value.nextCursor;
      }
      refuse('common.validation_failed');
    },
    /** @param {any} selection @param {number} revision @param {string} key @param {string} [desktopPlanId] */
    async select(selection, revision, key, desktopPlanId) {
      requireSchema('UnifiedSelection', selection);
      if (
        selection.identity.tenantId !== who.tenantId ||
        !['skill', 'plugin'].includes(selection.identity.kind)
      )
        refuse('common.forbidden');
      const result = await request(base + '/member/installations', {
        body: {
          clientId: who.hostId,
          selection,
          ...(desktopPlanId && { desktopPlanId }),
        },
        etag: '"' + revision + '"',
        key,
      });
      const row = requireInstallation(result.value);
      if (
        canonicalize(row.resource.identity) !==
          canonicalize(selection.identity) ||
        row.clientId !== who.hostId ||
        row.reportSource !== 'member' ||
        desiredState(row.resource) !==
          (['install', 'enable'].includes(selection.action)
            ? 'ENABLED'
            : selection.action === 'remove' &&
                Object.hasOwn(row.resource, 'desiredState')
              ? 'REMOVED'
              : 'DISABLED')
      )
        refuse('common.validation_failed');
      return row;
    },
    /** @param {any} row */
    async downloadTicket(row) {
      requireSchema('UnifiedInstallation', row);
      const selected = row.resource;
      const body = {
        clientId: who.hostId,
        identity: selected.identity,
        installationRevision: row.installationRevision,
      };
      const etag = '"' + row.installationRevision + '"';
      const canRenew =
        runtime.catalogSession &&
        selected.identity.kind === 'skill' &&
        desiredState(selected) === 'ENABLED';
      let ticket;
      let renew =
        canRenew && Date.parse(selected.lease.expiresAt) <= Date.now() + 30000;
      if (!renew) {
        try {
          ticket = (
            await request(base + '/member/download-tickets', { body, etag })
          ).value;
        } catch (error) {
          // An expired server lease can precede the local clock. Renew once,
          // using the existing package and revision, never selecting latest.
          if (
            !canRenew ||
            /** @type {any} */ (error).code !== 'common.not_found'
          )
            throw error;
          renew = true;
        }
      }
      if (renew) {
        ticket = (
          await request(base + '/member/renewals', {
            body: {
              ...body,
              selectionRevision: row.selectionRevision,
              releaseSequence: selected.releaseSequence,
            },
            etag,
          })
        ).value;
      }
      requireSchema('UnifiedDownloadTicket', ticket);
      const expected = renew
        ? {
            ...selected,
            envelope: ticket.resource.envelope,
            lease: ticket.resource.lease,
          }
        : selected;
      // CatalogDelivery.refreshDowngrade re-signs the same authorization
      // on a ticket copy. The selection keeps the original time and signature.
      // Compare every other field, particularly subject, target and grant ID.
      const granted = selected.downgradeAuthorization;
      const issued = ticket.resource.downgradeAuthorization;
      let comparable = ticket.resource;
      if (
        canRenew &&
        granted &&
        issued &&
        Date.parse(issued.issuedAt) >= Date.parse(granted.issuedAt) &&
        Date.parse(issued.expiresAt) >= Date.parse(granted.expiresAt) &&
        Date.parse(issued.expiresAt) > Date.parse(issued.issuedAt)
      ) {
        comparable = {
          ...ticket.resource,
          downgradeAuthorization: {
            ...issued,
            issuedAt: granted.issuedAt,
            expiresAt: granted.expiresAt,
            signature: granted.signature,
          },
        };
      }
      if (
        ticket.clientId !== who.hostId ||
        canonicalize(comparable) !== canonicalize(expected) ||
        (renew &&
          (ticket.resource.lease.revocationRevision <
            selected.lease.revocationRevision ||
            ticket.resource.envelope.statement.name !==
              selected.envelope.statement.name))
      )
        refuse('resource.signature_invalid');
      const ticketExpiresMs = Date.parse(ticket.expiresAt);
      if (!Number.isFinite(ticketExpiresMs)) {
        refuse('resource.signature_invalid');
      }
      const clientNowMs = Date.now();
      if (ticketExpiresMs > clientNowMs + 300000) {
        throw resourceFailure(
          'resource.signature_invalid',
          'clock_skew',
          'verification',
          JSON.stringify({
            detail: 'download_ticket_clock_skew',
            ticketExpiresAt: ticket.expiresAt,
            clientNow: new Date(clientNowMs).toISOString(),
            skewBeyondMaxMs: ticketExpiresMs - (clientNowMs + 300000),
          }),
        );
      }
      if (ticketExpiresMs <= clientNowMs) {
        throw resourceFailure(
          'resource.signature_invalid',
          'clock_skew',
          'verification',
          JSON.stringify({
            detail: 'download_ticket_expired_or_clock_ahead',
            ticketExpiresAt: ticket.expiresAt,
            clientNow: new Date(clientNowMs).toISOString(),
            expiredByMs: clientNowMs - ticketExpiresMs,
          }),
        );
      }
      if (renew) row.resource = expected;
      return ticket;
    },
    /** @param {any} row */
    async download(row) {
      const ticket = await this.downloadTicket(row);
      const ref = ticket.resource,
        id = ref.identity;
      if (
        ref.manifestDownloadPath !==
        base +
          '/packages/' +
          id.packageId +
          '/versions/' +
          id.versionId +
          '/manifest'
      )
        refuse('resource.signature_invalid');
      const manifest = /** @type {Buffer} */ (
        (await request(ref.manifestDownloadPath, { binary: true })).value
      );
      const artifacts = [];
      for (const artifact of ref.artifacts) {
        const { value } = await request(base + '/member/downloads', {
          body: {
            clientId: who.hostId,
            ticket: ticket.ticket,
            artifactId: artifact.artifactId,
          },
          etag: '"' + row.installationRevision + '"',
          binary: true,
          max: row.resource.identity.kind === 'plugin' ? 536870912 : 5242880,
        });
        artifacts.push(/** @type {Buffer} */ (value));
      }
      return {
        manifest,
        artifacts,
        revocations: Buffer.from(JSON.stringify(ticket.revocations)),
        ref,
      };
    },
    /** @param {any} report @param {()=>void} [checkCurrent] */
    async report(report, checkCurrent) {
      requireSchema('UnifiedInstallationReport', report);
      return request(base + '/member/installation-reports', {
        body: report,
        checkCurrent,
        etag: '"' + report.installationRevision + '"',
      });
    },
  };
}
