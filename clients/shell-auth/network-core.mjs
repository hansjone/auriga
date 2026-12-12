// Reuse the existing tested protocol/transport implementations. buildBroker
// bundles this seam into the standalone artifact; no plugin import at runtime.
export { NatsLink } from '../dsh-plugin/src/network/transport/nats-link.js';
export { networkInstallation } from '../dsh-plugin/src/network/installation.js';
export { createWsSocketFactory } from '../dsh-plugin/src/network/transport/ws-socket.js';
export {
  createDeviceProvider,
  createSystemProvider,
  verifyControlReceiptRecord,
} from './device-provider.mjs';
export { openTrustStore } from '../dsh-plugin/src/network/trust/store.js';
export { verifyEnvelopeWithRefresh } from '../dsh-plugin/src/network/trust/verifier.js';
export { parseStrictJson } from '../dsh-plugin/src/network/trust/jcs.js';
export { verifyFetchPage } from '../dsh-plugin/src/network/session/page.js';

export { createControlInstallation } from '../dsh-plugin/src/network/trust/installation-control.js';
export {
  detach,
  equal,
  structure,
} from '../dsh-plugin/src/network/trust/v2.js';
export { jsonLimits } from '../dsh-plugin/src/network/trust/v2-schema.js';
