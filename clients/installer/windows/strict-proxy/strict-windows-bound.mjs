// Run before any DSH, plugin or tool code. Never register from here: the
// kernel must already have classified this exact instance at creation.
import { closeSync, openSync } from 'node:fs';
import { device, unavailable } from './strict-windows-launch.mjs';

const ticket = new URL(import.meta.url).searchParams.get('auriga');
if (
  process.platform !== 'win32' ||
  !/^[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{32}$/.test(ticket)
)
  throw unavailable();
const path = device + 'bound-' + ticket;
function confirm() {
  try {
    closeSync(openSync(path, 'r'));
    return true;
  } catch {
    return false;
  }
}
if (!confirm()) throw unavailable();

// A lost device, revoked lease or BFE transition forces the supervised DSH
// to exit. This liveness check supplements the per-connection kernel decision.
setInterval(() => {
  if (!confirm()) process.exit(78);
}, 1000).unref();
