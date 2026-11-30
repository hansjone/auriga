/** Compatibility patch for existing Desktop compositions.
 * Startup defers only publication of new keys until the product route is ready.
 * Existing durable credentials and resolve() must remain untouched. Route
 * readiness is confirmed by desktop-dsh after ensureNativeProvider succeeds. */
export const inject = ['credentials'];

export async function apply() {}
