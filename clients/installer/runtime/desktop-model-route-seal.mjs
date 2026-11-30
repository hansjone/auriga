/** Seal the durable model credential before any consumer can resolve it.
 * Desktop defers publishing until ensureNativeProvider confirms the route;
 * this patch writes the refusal marker and seals resolve() as soon as the
 * credentials service appears, covering leftover values from abnormal exits. */
export const inject = ['credentials'];

/** @param {any} ctx @param {{ credentialsModule?: string }} config */
export async function apply(ctx, config = {}) {
  const moduleUrl = config.credentialsModule;
  if (!moduleUrl || !ctx?.credentials) return;
  const {
    MODEL_KEY_REF,
    MODEL_KEY_BLOCKED,
    sealNativeModelCredentialReads,
    confirmNativeModelRouteSeal,
    isNativeModelRouteArmed,
  } = await import(moduleUrl);
  if (isNativeModelRouteArmed()) return;
  const credentials = ctx.credentials;
  if (typeof credentials.set !== 'function') return;
  sealNativeModelCredentialReads(credentials);
  // Do not swallow write failures: armNativeModelRoute stays refused until
  // confirmNativeModelRouteSeal runs after a successful BLOCKED write.
  await credentials.set(MODEL_KEY_REF, MODEL_KEY_BLOCKED);
  confirmNativeModelRouteSeal();
}
