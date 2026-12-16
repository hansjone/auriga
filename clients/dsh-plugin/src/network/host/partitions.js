import { createHash } from 'node:crypto';
import { constants, open } from 'node:fs/promises';
import { join } from 'node:path';
import { createFileLedgerStore } from './store.js';

/** @param {string[]} parts */
export const partition = (...parts) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** @typedef {{realm:string,node:string}} Address */
/** @param {string} directory @param {string} scope @param {Address} address */
function route(directory, scope, { realm, node }) {
  return join(directory, 'nodes', partition(scope, realm, node));
}

/** @param {string} directory @param {string} scope @param {string} deviceKey */
function receipt(directory, scope, deviceKey) {
  return join(directory, 'registrations', partition(scope, deviceKey));
}

const invalid = () => new Error('invalid local network registration');

/** Read only the atomic index, never probe unlocked ledger snapshots.
 * @param {string} dir */
async function readIndex(dir) {
  let file;
  try {
    file = await open(
      join(dir, 'ledger.json'),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024) throw invalid();
    return JSON.parse(await file.readFile('utf8'));
  } catch (error) {
    if (/** @type {any} */ (error).code === 'ENOENT') return undefined;
    throw invalid();
  } finally {
    await file?.close();
  }
}

/** An index can be published once. A racing writer cannot replace the
 * original partition or redirect an existing device to another node.
 * @param {string} dir @param {string} value */
async function bind(dir, value) {
  const handle = await createFileLedgerStore({ dir }).open();
  try {
    const current = await handle.load();
    if (current === undefined) await handle.commit(value);
    else if (current !== value) throw invalid();
  } finally {
    await handle.close();
  }
}

/** Only a broker-verified registration may select a different writer.
 * An absent index uses the current login partition for in-place upgrades.
 * loadConnectionLedger still checks tenant, realm, node, history and created.
 * @param {string} directory @param {string} scope @param {string} deviceKey
 * @param {Address} address */
export async function registeredPartition(
  directory,
  scope,
  deviceKey,
  address,
) {
  const dir = route(directory, scope, address);
  const previous = await readIndex(dir);
  const key = previous === undefined ? deviceKey : previous;
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw invalid();
  return {
    key,
    async remember() {
      await bind(dir, key);
      if (deviceKey !== key) {
        await bind(
          receipt(directory, scope, deviceKey),
          JSON.stringify([address.realm, address.node]),
        );
      }
    },
  };
}

/** Offline diagnostics can only follow a recorded registration for this login.
 * @param {string} directory @param {string} scope @param {string} deviceKey */
export async function offlinePartition(directory, scope, deviceKey) {
  const raw = await readIndex(receipt(directory, scope, deviceKey));
  if (raw === undefined) return { key: deviceKey };
  if (typeof raw !== 'string') throw invalid();
  const parts = JSON.parse(raw);
  if (
    !Array.isArray(parts) ||
    parts.length !== 2 ||
    !parts.every(
      (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value),
    )
  )
    throw invalid();
  const [realm, node] = parts;
  const key = await readIndex(route(directory, scope, { realm, node }));
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw invalid();
  return { key, realm, node };
}
