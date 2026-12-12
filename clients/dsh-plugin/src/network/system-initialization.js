// Host-local authority, never a serializable registration field. Only the dedicated
// adapter supplies the capability from its fenced NodeControl session.
/** @type {WeakMap<object,()=>Promise<void>>} */
const pending = new WeakMap();

/** @param {{tenant:string,device:string,realm:string,node:string,created:boolean}} registration
 * @param {{realm:string,node:string,endpointId:string,bootstrapId:string,role:string}} lease
 * @param {string} tenant
 * @param {(id:string)=>Promise<void>} acknowledge */
export function bindSystemInitialization(
  registration,
  lease,
  tenant,
  acknowledge,
) {
  if (
    lease.role !== 'headquarters' ||
    !Object.isFrozen(registration) ||
    registration.tenant !== tenant ||
    registration.device !== lease.endpointId ||
    registration.realm !== lease.realm ||
    registration.node !== lease.node ||
    pending.has(registration)
  )
    throw new Error('system registration mismatch');
  const challenge = lease.bootstrapId;
  if (challenge === '') {
    if (registration.created !== false)
      throw new Error('system ledger already confirmed');
    return;
  }
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(challenge))
    throw new Error('invalid system initialization challenge');
  pending.set(registration, () => acknowledge(challenge));
}

/** @param {object} registration */
export function pendingSystemInitialization(registration) {
  return pending.has(registration);
}

/** Called only after validating the complete existing ledger or committing signed first READY,
 * before adopting the ledger or opening any business capability. The server checks the current
 * host, placement, challenge, expiry and registration in a single conditional update.
 * @param {object} registration */
export async function confirmSystemInitialization(registration) {
  const acknowledge = pending.get(registration);
  if (acknowledge) {
    pending.delete(registration);
    await acknowledge();
  }
}
