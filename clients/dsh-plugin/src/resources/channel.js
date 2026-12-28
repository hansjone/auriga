import { diagnoseResource, resourceFailure } from './diagnostics.js';
import { resourceRequest } from './broker-transport.js';
/* global AbortSignal */
import { catalogRoutes, watchCatalogIdentity } from './catalog-routes.js';
import { installBundledSkill } from './bundled-skill.js';
import { installSubmissionTools } from './submission-tools.js';
import { assertLocalPath, hostTime } from './host-lock.js';
import { readResourceRoots } from './trust.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
const prefix = '/auriga/resources';
const uuid =
  '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const reader = new RegExp(
  `^/api/resource/v1/packages(?:/${uuid}(?:/versions(?:/${uuid})?)?)?$`,
);

/** Validate the raw path before URL normalization. @param {string} path */
export function resourcePath(path) {
  if (typeof path !== 'string' || path.length > 4096 || /[#\\\s]/.test(path))
    throw new Error('resource path refused');
  const [pathname, query, extra] = path.split('?');
  if (!reader.test(pathname) || extra !== undefined)
    throw new Error('resource path refused');
  const params = new URLSearchParams(query);
  const paged =
    pathname.endsWith('/packages') || pathname.endsWith('/versions');
  for (const [key, value] of params) {
    if (
      !paged ||
      params.getAll(key).length !== 1 ||
      !['limit', 'cursor'].includes(key) ||
      (key === 'limit' &&
        (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > 200)) ||
      (key === 'cursor' && (!value || value.length > 2048))
    )
      throw new Error('resource query refused');
  }
  return path;
}

/** Native admission gates package reads and member-scoped catalogue operations.
 * Browser credentials never cross this boundary.
 * @param {{auth: {requestRejection(req: any): number | undefined}, current: () => any, memberHandler?:(runtime:any,req:any,res:any)=>Promise<any>, fetchImpl?: typeof fetch,ctx?:any,desktopSubmission?:boolean}} options */
export function createResourceHandler({
  auth,
  current,
  memberHandler,
  fetchImpl: _fetchImpl,
  ctx,
  desktopSubmission,
}) {
  const catalog = catalogRoutes({
    current,
    ctx,
    portal: desktopSubmission === false,
  });
  /** @param {any} req @param {any} res */
  const handle = async (req, res) => {
    /** @param {number} status @param {unknown} [body] */
    const send = (status, body = {}) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(JSON.stringify(body));
    };
    /** @param {string} reason */
    const unavailable = (reason) => {
      const failure = diagnoseResource(
        resourceFailure('common.unavailable', reason, 'runtime'),
        'runtime',
      );
      return send(failure.status, failure.body);
    };
    const rejection = auth.requestRejection(req);
    if (rejection !== undefined) return send(rejection);
    if (req.url?.startsWith(prefix + '/catalog/')) return catalog(req, res);
    if (req.url?.startsWith(prefix + '/local/')) {
      const runtime = current();
      if (!runtime) return unavailable('runtime_unavailable');
      if (!memberHandler) return unavailable('installer_unavailable');
      if (!runtime.resolve(req)) return send(401);
      return memberHandler(runtime, req, res);
    }
    if (req.method !== 'GET') return send(405);
    let path;
    try {
      if (!req.url?.startsWith(prefix + '/')) throw new Error('invalid prefix');
      path = resourcePath(req.url.slice(prefix.length));
    } catch {
      return send(403);
    }
    const runtime = current();
    if (!runtime) return unavailable('runtime_unavailable');
    const identity = runtime.resolve(req);
    if (!identity) return send(401);
    try {
      if (current() !== runtime || runtime.resolve(req) !== identity)
        return send(401);
      const response = await resourceRequest(runtime, path, {
        method: 'GET',
        headers: { accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const codes = {
          400: 'common.validation_failed',
          401: 'common.unauthenticated',
          403: 'common.forbidden',
          404: 'common.not_found',
          409: 'common.conflict',
          412: 'common.precondition_failed',
          429: 'common.rate_limited',
        };
        const failure = diagnoseResource(
          {
            code:
              codes[/** @type {400} */ (response.status)] ??
              'common.unavailable',
          },
          'platform',
        );
        return send(failure.status, failure.body);
      }
      if (
        !response.headers.get('content-type')?.startsWith('application/json')
      ) {
        await response.body?.cancel();
        throw resourceFailure(
          'common.unavailable',
          'platform_unreachable',
          'platform',
        );
      }
      const chunks = [];
      let size = 0;
      if (response.body) {
        const stream = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await stream.read();
            if (done) break;
            size += value.byteLength;
            if (size > 1048576) {
              await stream.cancel();
              throw resourceFailure(
                'common.unavailable',
                'platform_unreachable',
                'platform',
              );
            }
            chunks.push(value);
          }
        } finally {
          stream.releaseLock();
        }
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (current() !== runtime || runtime.resolve(req) !== identity)
        return send(401);
      return send(200, body);
    } catch (error) {
      if (current() !== runtime || !runtime.resolve(req))
        return send(401, { code: 'common.unauthenticated' });
      // This branch transports unsigned catalogue JSON. The strict wire parser
      // shares a verifier error code; a protocol failure here is not a bad signature.
      const failure = diagnoseResource(
        ['resource.signature_invalid', 'resource.digest_mismatch'].includes(
          /** @type {any} */ (error)?.code,
        )
          ? resourceFailure(
              'common.unavailable',
              'platform_unreachable',
              'platform',
            )
          : error,
        'platform',
      );
      return send(failure.status, failure.body);
    }
  };
  return Object.assign(handle, {
    warmInventory: catalog.warmInventory,
    reconcileCatalog: catalog.reconcile,
    memberService: catalog.memberService,
  });
}

/** @param {any} ctx @param {{auth: {requestRejection(req: any): number | undefined}, current: () => any,memberHandler?:(runtime:any,req:any,res:any)=>Promise<any>,desktopSubmission?:boolean,bindDesktopService?:(service:(runtime:any)=>any)=>void}} options */
export function installResourceChannel(ctx, options) {
  if (
    typeof ctx.effect !== 'function' ||
    typeof ctx.webServer?.register !== 'function'
  )
    return false;
  const handler = createResourceHandler({ ...options, ctx });
  if (options.desktopSubmission) {
    options.bindDesktopService?.(handler.memberService);
    installBundledSkill(ctx, 'auriga-resource-admin');
    // Desktop only. Pre-warm local inventory, host clock/drive checks and trust roots
    // in the background at startup so interactive views and first install open immediately.
    void handler.warmInventory().catch(() => {});
    void Promise.resolve()
      .then(() => {
        hostTime();
        assertLocalPath(process.env.DSH_HOME || join(homedir(), '.dsh'));
        return readResourceRoots(process.env.AURIGA_RESOURCE_TRUST_FILE);
      })
      .catch(() => {});
    installSubmissionTools(ctx, {
      current: options.current,
      service: handler.memberService,
      prepare: async (input) => {
        const { prepareDirectory } = await import('./submission-package.js');
        return prepareDirectory(input);
      },
    });
  }
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: prefix,
        handler,
      }),
    'auriga-dsh: resource catalogue and member installations',
  );
  ctx.effect(
    () =>
      watchCatalogIdentity({
        current: options.current,
        onChange: handler.reconcileCatalog,
      }),
    'auriga-dsh: shared skill identity observer',
  );
  return true;
}
