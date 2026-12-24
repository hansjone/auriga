/* global Headers, FormData */
import { dispatchResource } from './broker-dispatch.js';
import { hasPortalCatalog, portalCatalogRequest } from './portal-catalog.js';
import { parseStrictJson } from './json.js';

/** Race an async broker/runtime call against an optional AbortSignal without leaking listeners.
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal|undefined} signal
 * @returns {Promise<T>} */
function withSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(
      signal.reason ??
        Object.assign(new Error('resource request aborted'), {
          name: 'AbortError',
        }),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason ??
          Object.assign(new Error('resource request aborted'), {
            name: 'AbortError',
          }),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** Resource adapters retain their existing signed-wire validation. This private
 * route selector resolves only frozen operation metadata; it never performs HTTP
 * or forwards a target/header/identity to a broker as a generic request.
 * @param {any} runtime @param {string} path @param {any} [options] */
export async function resourceRequest(runtime, path, options = {}) {
  const fail = () => {
    throw Object.assign(new Error('common.validation_failed'), {
      code: 'common.validation_failed',
    });
  };
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    /[%\\#]/.test(path.split('?')[0]) ||
    path.split('/').some((p) => p === '..' || p === '.')
  )
    fail();
  const url = new URL(path, 'https://local.invalid');
  if (hasPortalCatalog(runtime))
    return portalCatalogRequest(runtime, path, options);
  const method = (options.method ?? 'GET').toLowerCase();
  const matches = [];
  for (const operation of runtime.operations ?? []) {
    if (!operation.route || operation.method !== method) continue;
    const parts = operation.route.split('/'),
      actual = url.pathname.split('/');
    if (parts.length !== actual.length) continue;
    const params = /** @type {Record<string,any>} */ ({});
    let match = true;
    for (let i = 0; i < parts.length; i++) {
      if (/^\{[^}]+\}$/.test(parts[i]))
        params[parts[i].slice(1, -1)] = actual[i];
      else if (parts[i] !== actual[i]) match = false;
    }
    if (match) matches.push({ operation, params });
  }
  if (matches.length !== 1 || !runtime.broker) fail();
  const { operation, params } = matches[0];
  const input = /** @type {Record<string,any>} */ ({ ...params });
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(input, key)) fail();
    if (
      (['includeCategories', 'includeInstallAccess'].includes(key) &&
        operation.operation === 'UnifiedListResourcePackages') ||
      (key === 'includeDownloadCount' &&
        ['UnifiedListResourcePackages', 'UnifiedGetResourcePackage'].includes(
          operation.operation,
        ))
    ) {
      if (value !== 'true' && value !== 'false') fail();
      input[key] = value === 'true';
      continue;
    }
    // Query strings are text; the broker contract takes a numeric market page.
    const numericPage =
      operation.operation === 'UnifiedListResourcePackages' &&
      key === 'page' &&
      /^[1-9]\d*$/.test(value) &&
      Number.isSafeInteger(Number(value));
    input[key] = key === 'limit' || numericPage ? Number(value) : value;
  }
  const headers = Object.fromEntries(new Headers(options.headers).entries());
  const safe = /** @type {Record<string,string>} */ ({});
  for (const name of operation.requestHeaders)
    if (headers[name] !== undefined) safe[name] = headers[name];
  if (Object.keys(safe).length) input.headers = safe;
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      const body = /** @type {Record<string,any>} */ ({});
      for (const [key, value] of options.body.entries()) {
        if (key === 'metadata') {
          if (typeof value !== 'string' && value.size > 1048576) fail();
          const bytes =
            typeof value === 'string'
              ? Buffer.from(value)
              : Buffer.from(await value.arrayBuffer());
          if (bytes.length > 1048576) fail();
          body.metadata = parseStrictJson(bytes, true);
        } else if (typeof value === 'string') body[key] = value;
        else {
          options.check?.();
          const ref = await withSignal(
            runtime.upload(Buffer.from(await value.arrayBuffer()), value.type),
            options.signal,
          );
          options.check?.();
          if (key === 'artifacts') (body.artifacts ??= []).push(ref);
          else body[key] = ref;
        }
      }
      body.artifacts ??= [];
      input.body = body;
    } else
      input.body =
        typeof options.body === 'string'
          ? JSON.parse(options.body)
          : options.body;
  }
  if (options.assertCurrent) await options.assertCurrent();
  options.check?.();
  let output;
  try {
    output = await withSignal(
      dispatchResource(runtime.broker, operation.operation, input),
      options.signal,
    );
  } catch (error) {
    // Keep the adapters' post-response identity fence and HTTP-category mapping.
    // Broker errors carry no upstream body or credentials across this boundary.
    if (
      operation.operation === 'UnifiedUploadResourceVersion' &&
      /** @type {{rule?:string}} */ (error)?.rule
    ) {
      options.check?.();
      throw error;
    }
    const status = {
      'common.validation_failed': 400,
      'common.unauthenticated': 401,
      'common.forbidden': 403,
      'common.not_found': 404,
      'common.conflict': 409,
      'common.precondition_failed': 412,
      'common.rate_limited': 429,
      'common.unavailable': 503,
    }[/** @type {{code?:string}} */ (error)?.code ?? ''];
    if (!status) throw error;
    return Response.json({}, { status });
  } finally {
    if (options.assertCurrent) {
      await options.assertCurrent();
      options.check?.();
    }
  }
  let value = output.body;
  if (
    [
      'UnifiedCreateDownloadTicket',
      'UnifiedRenewInstallation',
      'createMemberResourceDownloadTicket',
    ].includes(operation.operation)
  ) {
    const wire = value?.wire;
    const bytes =
      typeof wire === 'string' ? Buffer.from(wire, 'base64') : Buffer.alloc(0);
    if (
      !bytes.length ||
      bytes.length > 65536 ||
      bytes.toString('base64') !== wire
    )
      fail();
    value = bytes;
  }
  if (value?.streamId)
    value = await withSignal(
      runtime.readStream(value.streamId),
      options.signal,
    );
  return new Response(
    output.statusCode === 204
      ? null
      : value instanceof Uint8Array
        ? new Uint8Array(value)
        : JSON.stringify(value),
    {
      status: output.statusCode,
      headers: output.headers,
    },
  );
}
