import { randomBytes } from 'node:crypto';
import { createConnectRoutes } from './routes.js';

// A cloud worker owns a network, never a desktop login. Access requires
// both the Edge lease and DSH owner admission, including for status reads.
/** @param {any} admission @param {()=>any} current */
export function createCloudRoutes(admission, current) {
  // Rotate both the UI fence and the write capability when the worker
  // restarts or its verified system address changes.
  let scope = {
    network: /** @type {any} */ (null),
    address: '',
    generation: '',
    csrf: '',
  };
  const session = () => {
    const network = current();
    const status = network?.status;
    const address = status?.connected ? status.systemAddress : '';
    if (network !== scope.network || address !== scope.address) {
      scope = {
        network,
        address,
        generation: randomBytes(32).toString('hex'),
        csrf: randomBytes(32).toString('base64url'),
      };
    }
    return scope;
  };
  const authorized = (/** @type {any} */ req) =>
    admission.sameOrigin(req, req.method !== 'GET') &&
    (req.method === 'GET' || req.headers['x-auriga-csrf'] === session().csrf);
  const runtime = {
    prepare() {
      const { network, csrf, generation } = session();
      return {
        body: {
          available: true,
          configured: false,
          loggedIn: false,
          connected: false,
          cloudWorker: true,
          ...(network ? { csrf, cloudGeneration: generation } : {}),
          network: network?.status,
          capabilities: { consent: network?.consentAvailable === true },
        },
      };
    },
    resolve: () => !!current(),
    checkCsrf: authorized,
    get consentAvailable() {
      return current()?.consentAvailable === true;
    },
    messagingUI: (/** @type {any} */ req) => current().messagingUI(req),
    consentUI: (/** @type {any} */ req) => current().consentUI(req),
  };
  return Object.assign(
    createConnectRoutes({ admission, runtime, networkOnly: true }),
    { authorized },
  );
}
