// A live registration from the cloud socket may probe the first epoch.
// This capability alone never allows an empty ledger to be initialized.
const probes = new WeakSet();

/** @param {{created:boolean}} registration */
export function bindCloudProbe(registration) {
  if (registration.created !== false || !Object.isFrozen(registration))
    throw new Error('invalid cloud probe');
  probes.add(registration);
}

/** @param {object} registration */
export function isCloudProbe(registration) {
  return probes.has(registration);
}
