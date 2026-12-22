import { standalone } from './modes/standalone.js';
import { connect } from './modes/connect.js';
import { PROTOCOL_VERSION } from './protocol.js';

/** @typedef {import('./generated/steps').ClientStep} ClientStep */
/** @typedef {'standalone' | 'connect'} Mode */

export { PROTOCOL_VERSION };

/** @param {NodeJS.ProcessEnv} [env] @returns {Mode} */
export function selectMode(env = process.env) {
  const mode = env.AURIGA_MODE ?? 'standalone';
  if (mode !== 'standalone' && mode !== 'connect')
    throw new Error('Invalid AURIGA_MODE: ' + mode);
  return mode;
}

/**
 * Select the local or connected client factory.
 * @param {NodeJS.ProcessEnv} [env]
 */
export default function initialize(env = process.env) {
  return { standalone, connect }[selectMode(env)]();
}

export { standalone, connect };
export {
  createStandalone,
  createStandaloneCore,
  enrollEmergency,
  createMemoryStore,
  hashPassword,
  generateTotpSecret,
  totpCode,
} from './modes/standalone.js';
export { createEmergencyConnector } from './identity/emergency.js';
export { createOidcConnector } from './identity/oidc.js';
export {
  loadConnectors,
  createBuiltinConnectors,
} from './identity/registry.js';
export {
  createOidcHttp,
  publicAddress,
  localHost,
} from './identity/oidc-http.js';
export {
  checkProtocol,
  protocolInfo,
  MIN_SUPPORTED_PROTOCOL,
} from './protocol.js';
export {
  buildPostgresUrl,
  discoverPostgresEndpoint,
  getPluginPostgresConfig,
  pluginSchemaName,
  userDatabaseName,
} from './local/postgres-env.js';
