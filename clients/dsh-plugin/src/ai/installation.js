import { registerAurigaAdapter } from './index.js';
import { AdapterError } from './guard.js';

const DISCOVERY_NAMESPACE = 'auriga-desktop-models';

/** Native composition only. This import resolves the installed PUBLIC root;
 * never an environment-selected host path or a DSH internal implementation.
 * Generation ports must be supplied by native trusted composition. Browser
 * settings, model-directory ids and model-call inputs cannot supply them.
 * @param {{broker:any, origin:string, generation?: import('./types.js').GenerationPorts}} options */
export function createModelLifecycle({ broker, origin, generation }) {
  // Optional installation-owned restrictions only. DSH owns defaults and context
  // management; unknown metadata must not disable otherwise valid generation.
  const countInputTokens =
    typeof generation?.countInputTokens === 'function'
      ? generation.countInputTokens
      : undefined;
  const modelLimits = JSON.parse(JSON.stringify(generation?.modelLimits ?? {}));
  /** @type {any} */
  let llm;
  /** @type {import('./types.js').HostApi | undefined} */
  let hostApi;
  /** @type {ReturnType<typeof registerAurigaAdapter> | undefined} */
  let registration;
  let signedIn = false,
    closed = false,
    binding = 0;
  let diagnostic = 'llm_unavailable';
  /** @type {(() => void) | undefined} */ let stopDiscovery;
  const stop = () => {
    registration?.dispose();
    registration = undefined;
  };
  const detachDiscovery = () => {
    stopDiscovery?.();
    stopDiscovery = undefined;
  };
  const start = () => {
    if (closed || !signedIn || registration || !hostApi || !llm) return;
    try {
      registration = registerAurigaAdapter(llm, {
        hostApi,
        apiBase: origin,
        broker,
        modelLimits,
        countInputTokens,
      });
      diagnostic = 'model_directory_pending';
    } catch {
      diagnostic = 'public_api_unavailable';
    }
  };
  return {
    /** Bound by a separate optional ctx.inject(['llm']) child: losing LLM must
     * not tear down local authentication or Team tools.
     * @param {any} service */
    async attach(service) {
      const current = ++binding;
      stop();
      detachDiscovery();
      llm = undefined;
      if (typeof service?.registerAdapter !== 'function') {
        diagnostic = 'llm_unavailable';
        return () => {};
      }
      try {
        const api = await import('@deepseek-ai/dsh-llm');
        if (closed || binding !== current) return () => {};
        hostApi = api;
        llm = service;
        diagnostic = 'sign_in_required';
        // Use a separate namespace so personal pi-ai discovery is untouched.
        // The browser may name this route, never an endpoint or a credential.
        if (typeof service.registerModelDiscovery === 'function') {
          try {
            stopDiscovery = service.registerModelDiscovery(
              DISCOVERY_NAMESPACE,
              (
                /** @type {Record<string, unknown>} */ request,
                /** @type {AbortSignal} */ signal,
              ) => {
                if (
                  request?.provider !== 'auriga' ||
                  Object.keys(request).some((key) => key !== 'provider')
                )
                  throw new AdapterError('UNSUPPORTED_OPTION');
                if (!registration) throw new AdapterError('AUTH');
                return registration.adapter.discoverModels('auriga', signal);
              },
            );
          } catch {
            // An optional settings discovery seat must not block the adapter.
          }
        }
        start();
      } catch {
        diagnostic = 'public_api_unavailable';
      }
      return () => {
        if (binding !== current) return;
        binding++;
        stop();
        detachDiscovery();
        llm = undefined;
        diagnostic = 'llm_unavailable';
      };
    },
    login() {
      signedIn = true;
      start();
    },
    logout() {
      signedIn = false;
      stop();
      if (llm) diagnostic = 'sign_in_required';
    },
    close() {
      closed = true;
      binding++;
      signedIn = false;
      stop();
      detachDiscovery();
      llm = undefined;
    },
    get status() {
      const availability = registration?.adapter.availability;
      return {
        registered: !!registration,
        directoryAvailable: availability?.directoryAvailable === true,
        available: availability?.available === true,
        authorized: availability?.authorized === true,
        state: availability?.available ? 'model_ready' : diagnostic,
        credentialState: broker.state.current()?.state ?? 'unreachable',
        reauthenticationRequired:
          broker.state.current()?.state === 'reauth_required',
      };
    },
  };
}
