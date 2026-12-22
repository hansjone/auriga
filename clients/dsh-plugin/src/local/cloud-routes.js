import { randomBytes } from 'node:crypto';
import { createConnectRoutes } from './routes.js';

// A cloud worker owns a network, never a desktop login. Access requires
// both the Edge lease and DSH owner admission, including for status reads.
/** @param {any} admission @param {()=>any} current */
export function createCloudRoutes(admission, current) {
  const csrf = randomBytes(32).toString('base64url');
  const authorized = (/** @type {any} */ req) =>
    admission.sameOrigin(req, req.method !== 'GET') &&
    (req.method === 'GET' || req.headers['x-auriga-csrf'] === csrf);
  const runtime = {
    prepare() {
      const network = current();
      return {
        body: {
          available: true,
          configured: false,
          loggedIn: false,
          connected: false,
          cloudWorker: true,
          csrf,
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
