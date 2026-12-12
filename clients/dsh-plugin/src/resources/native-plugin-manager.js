/**
 * Thin adapter from DSH remote PluginManager RPC ({ok,value}) to panel-facing
 * nativePluginManager. Host methods use positional arguments.
 */

/**
 * @param {unknown} error
 * @returns {string|undefined}
 */
export function formatNativeError(error) {
  if (error == null || error === '') return undefined;
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const { message: rawMessage, diagnostic } =
      /** @type {{ message?: unknown, diagnostic?: unknown }} */ (error);
    const message =
      (typeof rawMessage === 'string' && rawMessage.trim()) ||
      (typeof diagnostic === 'string' && diagnostic.trim()) ||
      '';
    const code =
      typeof (/** @type {{code?: unknown}} */ (error).code) === 'string'
        ? /** @type {{code: string}} */ (error).code.trim()
        : '';
    if (message && code && message !== code) return `${message} (${code})`;
    if (message) return message;
    if (code) return code;
  }
  return String(error);
}

/**
 * @typedef {{ok?: boolean, error?: unknown, value?: any}} RpcResult
 */

/**
 * @param {() => any} getPluginManager
 */
export function createNativePluginManager(getPluginManager) {
  /**
   * @param {RpcResult} res
   */
  const unwrap = (res) => {
    if (res?.ok !== true)
      throw new Error(formatNativeError(res?.error) || 'plugin_rpc_failed');
    if (res.value?.error)
      throw new Error(
        formatNativeError(res.value.error) || 'plugin_rpc_failed',
      );
    return res.value;
  };
  /**
   * @param {RpcResult} res
   * @param {string} label
   */
  const unwrapList = (res, label) => {
    if (res?.ok !== true)
      throw new Error(formatNativeError(res?.error) || `${label}_failed`);
    if (!Array.isArray(res.value)) throw new Error(`${label}_invalid`);
    return res.value;
  };
  return {
    /** @param {string} packageName */
    async inspect(packageName) {
      const api = getPluginManager();
      if (!api || typeof api.listBundles !== 'function') return null;
      const [bundlesRes, pluginsRes] = await Promise.all([
        api.listBundles(),
        typeof api.listPlugins === 'function'
          ? api.listPlugins()
          : Promise.resolve({ ok: true, value: [] }),
      ]);
      const bundles = unwrapList(bundlesRes, 'list_bundles');
      const plugins =
        typeof api.listPlugins === 'function'
          ? unwrapList(pluginsRes, 'list_plugins')
          : [];
      const row = bundles.find(
        (/** @type {any} */ item) => item?.name === packageName,
      );
      if (!row) return null;
      /** @type {Map<string, any>} */
      const byEntryId = new Map();
      for (const entry of plugins) {
        if (entry?.entryId) byEntryId.set(entry.entryId, entry);
      }
      const members = Array.isArray(row.rows) ? row.rows : [];
      const seen = new Set();
      /** @type {any[]} */
      const components = [];
      for (const member of members) {
        const live = member?.entryId
          ? byEntryId.get(member.entryId)
          : undefined;
        const entryId = live?.entryId ?? member?.entryId;
        const identity =
          entryId || member?.rowId || live?.moduleName || member?.moduleName;
        if (!identity || seen.has(identity)) continue;
        seen.add(identity);
        components.push({
          entryId: entryId || undefined,
          moduleName: live?.moduleName ?? member?.moduleName ?? row.name,
          title: live?.title ?? member?.title ?? live?.name ?? member?.name,
          description: live?.description ?? member?.description,
          meta: member?.meta ?? live?.meta,
          enabled: Boolean(live?.enabled ?? member?.enabled),
          fiberPhase: live?.fiberPhase ?? member?.fiberPhase,
          error: formatNativeError(live?.error ?? member?.error),
        });
      }
      return {
        name: row.name,
        version: row.version,
        description: row.description,
        meta: row.meta,
        enabled: Boolean(row.enabled),
        installed: Boolean(row.installed),
        removable: row.removable !== false,
        source: typeof row.source === 'string' ? row.source : undefined,
        error: formatNativeError(row.error),
        components,
      };
    },
    /**
     * @param {string} name
     * @param {boolean} enabled
     */
    async setBundleEnabled(name, enabled) {
      const api = getPluginManager();
      if (!api || typeof api.setBundleEnabled !== 'function')
        throw new Error('plugin_manager_unavailable');
      const value = unwrap(await api.setBundleEnabled(name, enabled));
      return { restartRequired: value?.application === 'restart-required' };
    },
    /**
     * @param {string} entryId
     * @param {boolean} enabled
     */
    async setPluginEnabled(entryId, enabled) {
      const api = getPluginManager();
      if (!api || typeof api.setPluginEnabled !== 'function')
        throw new Error('plugin_manager_unavailable');
      const value = unwrap(await api.setPluginEnabled(entryId, enabled));
      return { restartRequired: value?.application === 'restart-required' };
    },
    /** @param {string} name */
    async removeBundle(name) {
      const api = getPluginManager();
      if (!api || typeof api.removeBundle !== 'function')
        throw new Error('plugin_manager_unavailable');
      const value = unwrap(await api.removeBundle(name));
      return { restartRequired: value?.application === 'restart-required' };
    },
  };
}
