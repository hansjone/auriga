import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { diagnoseResource } from './diagnostics.js';
import {
  catalogService,
  desktopSkillRestartAvailable,
} from './catalog-service.js';
import { catalogApi, catalogIdentity } from './catalog-api.js';
import { desktopPlan } from './desktop-distribution.js';
import { catalogHost } from './catalog-host.js';
import { resourceHost } from './host.js';
import {
  validPluginVersion,
  validOverwriteSourceId,
} from './plugin-version.js';
import { createPrivateSkills } from './private-skills.js';
import { exact, refuse, uuid } from './trust.js';
import { parseStrictJson, canonicalize } from './json.js';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { assertLocalPath } from './host-lock.js';
import { createCatalogIdentityFence } from './identity-fence.js';
import {
  inventoryComplete,
  inventoryReader,
  localInventory,
  localObservation,
} from './local-inventory.js';

/** Owner identity changes must clear the old complete active view even without an HTTP request.
 * This is a content observer only; it neither runs a guardian nor recovers another writer's lock.
 * @param {{current:()=>any,home?:string,onChange?:(event:{changed:boolean})=>Promise<any>}} options */
export function watchCatalogIdentity({
  current,
  home = process.env.DSH_HOME,
  onChange,
}) {
  if (!home) return () => {};
  const fence = createCatalogIdentityFence({ home });
  const state = join(home, 'auriga/guardian/state.json');
  let closed = false,
    running = false;
  /** @type {any} */ let runtimeSeen;
  let stamp = '',
    fingerprint = '',
    previous = '';
  // E may rewrite revision/clock every second. Only meaningful guardian changes
  // bypass the service's minute schedule; the cheap file observer takes no C lock.
  const guardianFingerprint = () => {
    try {
      assertLocalPath(state);
      if (!existsSync(state)) {
        stamp = '';
        return 'missing';
      }
      const stat = lstatSync(state);
      if (!stat.isFile() || stat.size > 2097152)
        throw new Error('invalid state');
      const current = stat.mtimeMs + ':' + stat.ino + ':' + stat.size;
      if (current !== stamp) {
        const value = parseStrictJson(readFileSync(state), true);
        fingerprint = canonicalize({
          guardian: value.guardian,
          pendingIsolation: value.pendingIsolation ?? null,
        });
        stamp = current;
      }
      return fingerprint;
    } catch {
      stamp = '';
      return 'invalid';
    }
  };
  const tick = () => {
    if (closed || running) return;
    const runtime = current();
    if (!runtime) return;
    const fingerprint = guardianFingerprint();
    const changed = runtime !== runtimeSeen || fingerprint !== previous;
    runtimeSeen = runtime;
    previous = fingerprint;
    running = true;
    void (existsSync(state) ? fence.fromRuntime(runtime) : Promise.resolve())
      .then(() => {
        if (!closed) return onChange?.({ changed });
      })
      .catch((error) => {
        if (!closed) diagnoseResource(error, 'catalog');
      })
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, 1000);
  timer.unref();
  tick();
  return () => {
    closed = true;
    fence.close();
    clearInterval(timer);
  };
}
/** @param {{requestId:string,decision:string,identity:ReturnType<typeof catalogIdentity>}} request */
function requestSkillRestart(request) {
  return new Promise((resolve) => {
    const operationId = randomUUID();
    const finish = (/** @type {boolean} */ accepted) => {
      clearTimeout(timeout);
      process.off('message', receive);
      process.off('disconnect', disconnected);
      resolve(accepted);
    };
    const disconnected = () => finish(false);
    const receive = (/** @type {any} */ message) => {
      if (
        message?.aurigaDesktop === 'skill-restart-result' &&
        message.operationId === operationId
      )
        finish(message.accepted === true);
    };
    const timeout = setTimeout(disconnected, 3000);
    process.on('message', receive);
    process.once('disconnect', disconnected);
    try {
      process.send?.(
        { aurigaDesktop: 'skill-restart', operationId, ...request },
        undefined,
        undefined,
        (error) => {
          if (error) finish(false);
        },
      );
    } catch {
      finish(false);
    }
  });
}

/** Native admission has already bound the request to this DSH owner.
 * Local routes never forward browser cookies, tokens, client IDs or filesystem roots.
 * @param {{current:()=>any,ctx?:any,portal?:boolean,fetchImpl?:typeof fetch,service?:(runtime:any)=>any}} options */
export function catalogRoutes(options) {
  const services = new WeakMap();
  const host = catalogHost(options.ctx, options.portal);
  const pluginHost = resourceHost(options.ctx);
  let inventoryRevision = 1;
  let inventoryScan = 0;
  const inventoryEpoch = randomUUID();
  const reader = inventoryReader(
    async (refresh) => {
      const revision = inventoryRevision;
      const scan = ++inventoryScan;
      const snapshot = await localInventory({
        refresh,
        pluginHost,
        host,
        privateSkills: {
          list: createPrivateSkills({
            home: process.env.DSH_HOME || join(homedir(), '.dsh'),
          }).inventory,
        },
      });
      return {
        ...snapshot,
        inventoryRevision: revision,
        inventoryEpoch,
        inventoryScan: scan,
      };
    },
    Date.now,
    inventoryComplete,
  );
  const invalidateInventory = () => {
    inventoryRevision++;
    reader.invalidate();
    pluginHost.invalidate();
  };
  /** @type {string|undefined} */ let inventoryIdentity;
  let inventoryIdentityChecked = false;
  /** @param {any} runtime */
  const checkInventoryIdentity = (runtime) => {
    let identity;
    try {
      if (runtime)
        identity = canonicalize([
          catalogIdentity(runtime),
          runtime.catalogGeneration?.() ?? null,
        ]);
    } catch {
      // Local-only inventory remains available outside platform admission.
    }
    if (identity !== inventoryIdentity) {
      inventoryIdentity = identity;
      if (inventoryIdentityChecked) invalidateInventory();
    }
    inventoryIdentityChecked = true;
  };
  const inventory = (refresh = false) => {
    checkInventoryIdentity(options.current());
    // Expired observations must never attest to the current installation.
    return reader.read(refresh);
  };
  options.ctx?.on?.('plugin-manager/changed', () => {
    invalidateInventory();
    services.get(options.current())?.value.invalidatePluginSync?.();
  });
  options.ctx?.on?.('auriga/private-skills/changed', invalidateInventory);
  /** @param {any} runtime @param {ReturnType<typeof catalogIdentity>} who */
  function service(runtime, who) {
    checkInventoryIdentity(runtime);
    const key = canonicalize([who, runtime.catalogGeneration?.() ?? null]);
    let cached = services.get(runtime);
    if (cached?.key !== key) {
      const home = process.env.DSH_HOME || join(homedir(), '.dsh');
      const value =
        options.service?.(runtime) ??
        catalogService({
          runtime,
          current: options.current,
          home,
          privateSkills: createPrivateSkills({ home }),
          host,
          pluginHost,
          invalidateInventory,
          trustFile: process.env.AURIGA_RESOURCE_TRUST_FILE,
          fetchImpl: options.fetchImpl,
        });
      cached = { key, value };
      services.set(runtime, cached);
    }
    return cached.value;
  }
  const handle = async (/** @type {any} */ req, /** @type {any} */ res) => {
    const send = (/** @type {number} */ status, /** @type {any} */ body) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(JSON.stringify(body));
    };
    const write = req.method === 'POST',
      path = req.url.slice('/auriga/resources/catalog/'.length);
    if (req.method !== 'GET' && !write) return send(405, {});
    const runtime = options.current();
    // Local inventory is strictly local and must remain visible even when
    // cloud authentication or platform connectivity is unavailable.
    if (!write && path === 'local-inventory') {
      const snapshot = await inventory(
        req.headers?.['x-auriga-inventory-refresh'] === '1',
      );
      return send(200, snapshot);
    }
    if (
      !write &&
      path === 'installations' &&
      (!runtime || !runtime.resolve(req))
    ) {
      const snapshot = await inventory();
      return send(200, {
        items: [],
        offline: true,
        cloudUnavailable: true,
        sharedAvailable: false,
        sharedUnavailableReason: 'platform_offline',
        ...snapshot,
      });
    }
    if (!runtime || !runtime.resolve(req))
      return send(401, { code: 'common.unauthenticated' });
    if (
      write &&
      (req.headers['x-auriga-catalog'] !== '1' ||
        !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '') ||
        (req.headers['sec-fetch-site'] &&
          !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])))
    )
      return send(403, { code: 'common.forbidden' });
    // Custom JSON header requires a CORS preflight; this handler never allows cross-origin requests.
    if (write && req.headers.origin) {
      try {
        const origin = new URL(req.headers.origin);
        if (
          origin.origin !== req.headers.origin ||
          !['http:', 'https:'].includes(origin.protocol)
        )
          return send(403, { code: 'common.forbidden' });
        if (
          origin.host !== req.headers.host &&
          origin.origin !== process.env.AURIGA_SETTINGS_UI_ORIGIN
        )
          return send(403, { code: 'common.forbidden' });
      } catch {
        return send(403, { code: 'common.forbidden' });
      }
    }
    try {
      const api = catalogApi({
        runtime,
        supportsAutoInstall: pluginHost.supportsAutoInstall,
        current: options.current,
        fetchImpl: options.fetchImpl,
      });
      const owner = req.headers?.['x-auriga-catalog-owner'];
      const generation = req.headers?.['x-auriga-catalog-generation'];
      if (
        (write &&
          runtime.catalogSession &&
          (owner === undefined || generation === undefined)) ||
        (owner !== undefined && owner !== api.who.ownerId) ||
        (generation !== undefined &&
          generation !== runtime.catalogGeneration?.())
      )
        throw Object.assign(new Error('common.unauthenticated'), {
          code: 'common.unauthenticated',
          catalogScopeMismatch: true,
        });
      if (
        !write &&
        /^packages(?:\/[a-f0-9-]{36}(?:\/versions(?:\/[a-f0-9-]{36})?)?)?(?:\?[^#\\]*)?$/.test(
          path,
        )
      ) {
        const [pathname, query] = path.split('?');
        const params = new URLSearchParams(query);
        for (const [key, value] of params) {
          if (
            ![
              'cursor',
              'limit',
              'kind',
              'page',
              'search',
              'sort',
              'tag',
              'tagLocale',
              'category',
            ].includes(key) ||
            (key === 'kind' && !['plugin', 'skill'].includes(value)) ||
            params.getAll(key).length !== 1 ||
            (key === 'limit' &&
              !/^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$/.test(value)) ||
            (key === 'cursor' && (!value || value.length > 2048)) ||
            (key === 'page' && !/^[1-9][0-9]*$/.test(value)) ||
            (key === 'search' && value.length > 200) ||
            (key === 'category' &&
              (pathname !== 'packages' || !/^[a-z0-9-]{1,64}$/.test(value))) ||
            (key === 'tag' &&
              (pathname !== 'packages' ||
                !value.trim() ||
                value.length > 200)) ||
            (key === 'tagLocale' &&
              (pathname !== 'packages' ||
                !params.has('tag') ||
                !['en', 'zh-CN'].includes(value))) ||
            (key === 'sort' &&
              value !== '' &&
              ![
                'publishedAt',
                'installationCount',
                'downloadCount',
                'starCount',
                'name',
              ].includes(value)) ||
            (params.has('page') && params.has('cursor'))
          )
            refuse('common.validation_failed');
        }
        if (params.get('sort') === '') params.delete('sort');
        const hasMarketQuery =
          (params.get('search')?.trim().length ?? 0) > 0 ||
          params.has('sort') ||
          params.has('category') ||
          params.has('tag');
        if (hasMarketQuery && params.has('cursor'))
          refuse('common.validation_failed');
        if (
          pathname === 'packages' &&
          hasMarketQuery &&
          !params.has('page') &&
          !params.has('cursor')
        )
          params.set('page', '1');
        if (
          pathname === 'packages' ||
          /^packages\/[a-f0-9-]{36}$/.test(pathname)
        )
          params.set('includeDownloadCount', 'true');
        if (pathname === 'packages' && params.has('page'))
          params.set('includeCategories', 'true');
        if (
          pathname === 'packages' &&
          !runtime.catalogSession &&
          runtime.operations?.some(
            (/** @type {any} */ op) =>
              op.operation === 'UnifiedRequestCatalogInstallAccess',
          )
        )
          params.set('includeInstallAccess', 'true');
        const read = () =>
          api.request(
            '/api/resource/v1/catalog/' +
              pathname +
              (params.size ? '?' + params : ''),
          );
        const { value } = await read()
          .catch((error) => {
            if (
              error?.code !== 'common.validation_failed' ||
              !params.has('includeInstallAccess')
            )
              throw error;
            params.delete('includeInstallAccess');
            return read();
          })
          .catch((error) => {
            if (
              error?.code !== 'common.validation_failed' ||
              !params.has('includeCategories') ||
              params.has('category')
            )
              throw error;
            params.delete('includeCategories');
            return read();
          })
          .catch((error) => {
            if (
              error?.code !== 'common.validation_failed' ||
              params.has('category') ||
              !params.has('includeDownloadCount')
            )
              throw error;
            // A pre-upgrade local broker can reject the new query field.
            params.delete('includeDownloadCount');
            return read();
          });
        if (
          value.items &&
          value.items.some(
            (/** @type {any} */ item) =>
              !['skill', 'plugin'].includes(item.kind) ||
              (params.has('kind') && item.kind !== params.get('kind')),
          )
        )
          refuse('common.validation_failed');
        // Market cards can render platform metadata immediately. Their separate
        // installations request supplies the local inventory, even when an old
        // list summary needs a version manifest to identify its native package.
        // Interactive detail and legacy callers keep native observations inline.
        const summary =
          (pathname === 'packages' ||
            /^packages\/[a-f0-9-]{36}\/versions\/[a-f0-9-]{36}$/.test(
              pathname,
            )) &&
          req.headers?.['x-auriga-catalog-view'] === 'summary';
        if (!summary) {
          const snapshot = await inventory();
          const rows = Array.isArray(value.items) ? value.items : [value];
          const byId = new Map(
            snapshot.localResources.map((item) => [item.id, item]),
          );
          // Match against local inventory directly in memory (0 extra version RPCs).
          for (const row of rows) {
            if (!row.manifest && !row.defaultVersionId) continue;
            row.localObservation = localObservation(row, snapshot, byId);
          }
          api.check();
        }
        for (const row of Array.isArray(value.items) ? value.items : [value]) {
          delete row.upgradeAvailable;
          delete row.upgradeFromVersion;
          delete row.upgradeOverwriteConfirm;
          delete row.overwriteSourceId;
        }
        // Restricted market summaries do not grant access to version metadata.
        const eligible = Array.isArray(value.items)
          ? value.items.filter(
              (/** @type {any} */ row) =>
                !row.installAccess || row.installAccess.state === 'allowed',
            )
          : undefined;
        const catalog = service(runtime, api.who);
        if (pathname === 'packages' && Array.isArray(value.items))
          catalog.rememberMarketNames?.(value.items);
        await catalog.annotatePluginUpgrades?.(
          eligible ? { ...value, items: eligible } : value,
          pathname,
        );
        api.check();
        return send(200, value);
      }
      const s = service(runtime, api.who);
      if (!write && path === 'plugin-progress') {
        api.check();
        return send(200, { operation: s.pluginOperation?.() ?? null });
      }
      if (!write && path === 'doctor') {
        api.check();
        return send(200, await s.doctor());
      }
      if (!write && path === 'installations') {
        // A cold scan should not delay the independent platform ledger request.
        const [snapshot, result] = await Promise.all([
          inventory(),
          Promise.resolve()
            .then(() => s.list({ reconcile: false }))
            .catch((error) => {
              return {
                identity: api.who,
                items: [],
                offline: true,
                sharedAvailable: false,
                sharedUnavailableReason:
                  /** @type {any} */ (error)?.code === 'common.unauthenticated'
                    ? 'unauthenticated'
                    : 'platform_offline',
              };
            }),
        ]);
        // Both reads may outlive the platform session that started them.
        api.check();
        return send(200, {
          ...result,
          items:
            s.panelInstallations?.(result.items, snapshot.localResources) ??
            result.items,
          ...(result.offline === true ? { cloudUnavailable: true } : {}),
          ...snapshot,
        });
      }
      if (!write) return send(404, {});
      const personal = path === 'private-skills';
      if (personal && !runtime.catalogSession)
        return send(403, { code: 'common.forbidden' });
      const limit = personal ? 1048576 : 65536;
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        if ((bytes += chunk.length) > limit) return send(413, {});
        chunks.push(chunk);
      }
      const input = parseStrictJson(
        Buffer.concat(chunks),
        false,
        undefined,
        personal,
      );
      if (path === 'desktop-plan') {
        if (!exact(input, ['packageIds']) || !Array.isArray(input.packageIds))
          refuse('common.validation_failed');
        const plan = await desktopPlan(api, runtime, input.packageIds);
        const items = plan.items.filter(
          (/** @type {any} */ item) => item.status === 'ready',
        );
        if (items.length) await s.annotatePluginUpgrades?.({ items }, path);
        api.check();
        return send(200, plan);
      }
      if (personal) {
        // Member-local only. Never forward skill files or edits to the platform.
        const home = process.env.DSH_HOME;
        if (!home) refuse('common.unavailable');
        if (
          typeof input?.enabled !== 'boolean' ||
          typeof input.name !== 'string'
        )
          refuse('common.validation_failed');
        const skills = createPrivateSkills({ home });
        const fields = ['action', 'enabled', 'name'];
        api.check();
        if (input.action === 'read' && exact(input, fields)) {
          const { files, revision } = await skills.read(
            input.name,
            input.enabled,
          );
          api.check();
          return send(200, { source: files['SKILL.md'], revision });
        }
        fields.push('revision');
        if (input.action === 'edit' && typeof input.source === 'string')
          fields.push('source');
        else if (!['enable', 'disable', 'remove'].includes(input.action))
          refuse('common.validation_failed');
        if (!exact(input, fields) || typeof input.revision !== 'string')
          refuse('common.validation_failed');
        await skills.change(input);
        invalidateInventory();
        api.check();
        return send(200, { updated: true });
      }
      if (path === 'skill-restart') {
        if (
          !exact(input, ['requestId', 'decision']) ||
          !uuid(input.requestId) ||
          !['restart', 'later'].includes(input.decision)
        )
          refuse('common.validation_failed');
        if (!desktopSkillRestartAvailable()) refuse('common.unavailable');
        api.check();
        const accepted = await requestSkillRestart({
          requestId: input.requestId,
          decision: input.decision,
          identity: api.who,
        });
        if (!accepted) refuse('common.conflict');
        return send(202, { accepted: true });
      }
      if (path === 'install-requests') {
        if (runtime.catalogSession)
          return send(403, { code: 'common.forbidden' });
        if (
          !(
            exact(input, ['packageId', 'reason', 'key']) ||
            (exact(input, ['packageId', 'versionId', 'reason', 'key']) &&
              uuid(input.versionId))
          ) ||
          !uuid(input.packageId) ||
          typeof input.reason !== 'string' ||
          !input.reason.trim() ||
          input.reason.length > 1024 ||
          typeof input.key !== 'string' ||
          !/^[\x21-\x7e]{1,128}$/.test(input.key)
        )
          refuse('common.validation_failed');
        const { value } = await api.request(
          '/api/resource/v1/catalog/packages/' +
            input.packageId +
            '/install-requests',
          {
            body: {
              reason: input.reason.trim(),
              ...(input.versionId && { versionId: input.versionId }),
            },
            key: input.key,
          },
        );
        api.check();
        return send(200, value);
      }
      const star = /^packages\/([a-f0-9-]{36})\/star$/.exec(path);
      if (star) {
        if (
          !exact(input, ['starred']) ||
          typeof input.starred !== 'boolean' ||
          !uuid(star[1])
        )
          refuse('common.validation_failed');
        const { value } = await api.request(
          '/api/resource/v1/catalog/packages/' + star[1] + '/star',
          { body: input },
        );
        return send(200, value);
      }
      let result;
      if (
        path === 'actions' &&
        (exact(input, [
          'packageId',
          'versionId',
          'action',
          'revision',
          'key',
        ]) ||
          exact(input, [
            'packageId',
            'versionId',
            'action',
            'revision',
            'key',
            'confirmation',
          ]) ||
          (input.action === 'install' &&
            input.upgrade === true &&
            (input.overwriteFromVersion === undefined ||
              validPluginVersion(input.overwriteFromVersion)) &&
            (input.overwriteSourceId === undefined ||
              (input.overwriteFromVersion !== undefined &&
                validOverwriteSourceId(input.overwriteSourceId))) &&
            exact(input, [
              'packageId',
              'versionId',
              'action',
              'revision',
              'key',
              'upgrade',
              ...(input.overwriteFromVersion !== undefined
                ? ['overwriteFromVersion']
                : []),
              ...(input.overwriteSourceId !== undefined
                ? ['overwriteSourceId']
                : []),
            ])))
      ) {
        try {
          result = await s.apply(input, true);
        } finally {
          invalidateInventory();
        }
      } else if (path === 'observe' && exact(input, ['packageId', 'preset']))
        result = await s.observe(input.packageId, input.preset);
      else if (
        path === 'repair' &&
        exact(input, ['action']) &&
        [
          'reclaim_stale_lock',
          'clean_orphans',
          'refresh_trust_and_sync',
          'clear_stale_failures',
        ].includes(input.action)
      )
        result = await s.repair(input.action);
      else if (path === 'submission-targets' && exact(input, ['snapshotId']))
        result = await s.targets(input.snapshotId);
      else if (
        path === 'submissions' &&
        (exact(input, [
          'snapshotId',
          'version',
          'license',
          'author',
          'reason',
          'permissions',
          'key',
        ]) ||
          exact(input, [
            'snapshotId',
            'version',
            'license',
            'author',
            'reason',
            'permissions',
            'key',
            'packageId',
          ]))
      )
        result = await s.submit(input);
      else return send(400, { code: 'common.validation_failed' });
      api.check();
      return send(path === 'actions' ? 202 : 200, result);
    } catch (error) {
      if (
        !write &&
        path === 'installations' &&
        /** @type {any} */ (error)?.catalogScopeMismatch !== true
      ) {
        const snapshot = await inventory();
        return send(200, {
          items: [],
          offline: true,
          cloudUnavailable: true,
          sharedAvailable: false,
          sharedUnavailableReason:
            /** @type {any} */ (error)?.code === 'common.unauthenticated'
              ? 'unauthenticated'
              : 'platform_offline',
          ...snapshot,
        });
      }
      const failure = diagnoseResource(error, 'catalog');
      return send(failure.status, failure.body);
    }
  };
  return Object.assign(handle, {
    warmInventory: inventory,
    /** Reuse the current member catalogue for desktop tools. @param {any} runtime */
    memberService(runtime) {
      if (options.current() !== runtime)
        return refuse('common.unauthenticated');
      return service(runtime, catalogIdentity(runtime));
    },
    /** @param {{changed?:boolean}} [event] */
    async reconcile(event) {
      if (event?.changed) invalidateInventory();
      const runtime = options.current();
      if (!runtime) return;
      if (!runtime.identity?.()) {
        services.delete(runtime);
        return;
      }
      await service(runtime, catalogIdentity(runtime)).reconcile(event);
    },
  });
}
