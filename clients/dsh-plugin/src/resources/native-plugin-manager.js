/**
 * Thin adapter from DSH remote PluginManager RPC ({ok,value}) to panel-facing
 * nativePluginManager. Host methods use positional arguments.
 */

/** @type {Record<string, string>} */
const managementErrorZh = {
  'management-required': '插件管理所需，无法停用或卸载。',
  unaddressable: '该组件没有可管理的配置项。',
  'unknown-plugin': '找不到该插件。',
  'invalid-spec': '插件名称或版本格式无效。',
  'ambiguous-install': '安装请求匹配了多个插件。',
  'not-bundle': '此包未声明为插件组合包。',
  'not-removable': '此插件无法卸载。',
  'stop-profile': '请先关闭当前运行环境。',
  'bundle-in-use': '此插件仍在使用中。',
  'stale-approval': '确认已过期，请重新操作。',
  'incompatible-version': '此插件与当前 DSH 版本不兼容。',
  'operation-error': 'DSH 报告了插件操作错误。',
};

/** Public ManagementError.incompatible lists only unmet DSH constraints.
 * @param {any} error */
export function nativeVersionDetail(error) {
  if (
    error?.code !== 'incompatible-version' ||
    !Array.isArray(error.incompatible)
  )
    return '';
  const lines = [];
  for (const issue of error.incompatible) {
    if (
      !issue ||
      typeof issue.runtimeVersion !== 'string' ||
      !issue.runtimeVersion.trim() ||
      typeof issue.name !== 'string' ||
      typeof issue.version !== 'string' ||
      !issue.requirements ||
      typeof issue.requirements !== 'object' ||
      Array.isArray(issue.requirements)
    )
      continue;
    const ranges = Object.entries(issue.requirements)
      .filter(
        ([key, range]) =>
          (key === 'engines.dsh' ||
            /^@deepseek-ai\/dsh(?:-[\w.-]+)?$/.test(key)) &&
          typeof range === 'string' &&
          range.trim(),
      )
      .map(([key, range]) => `${key} ${range}`);
    if (ranges.length)
      lines.push(
        `DSH ${issue.runtimeVersion} · ${issue.name}@${issue.version} (${ranges.join(', ')})`,
      );
  }
  // A single install may report the same package more than once.
  return [...new Set(lines)].join('\n').slice(0, 4000);
}

/**
 * @param {unknown} error
 * @param {string} [locale]
 * @returns {string|undefined}
 */
export function formatNativeError(error, locale = 'en') {
  if (error == null || error === '') return undefined;
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const { message: rawMessage, diagnostic } =
      /** @type {{ message?: unknown, diagnostic?: unknown }} */ (error);
    const message =
      nativeVersionDetail(error) ||
      (typeof rawMessage === 'string' && rawMessage.trim()) ||
      (typeof diagnostic === 'string' && diagnostic.trim()) ||
      '';
    const code =
      typeof (/** @type {{code?: unknown}} */ (error).code) === 'string'
        ? /** @type {{code: string}} */ (error).code.trim()
        : '';
    if (!locale.startsWith('en') && Object.hasOwn(managementErrorZh, code)) {
      const status = managementErrorZh[code];
      return message && message !== code ? `${status} ${message}` : status;
    }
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
 * @param {() => string} [getLocale]
 */
export function createNativePluginManager(
  getPluginManager,
  getLocale = () => 'en',
) {
  const format = (/** @type {unknown} */ error) =>
    formatNativeError(error, getLocale());
  /**
   * @param {RpcResult} res
   */
  const unwrap = (res) => {
    if (res?.ok !== true)
      throw new Error(format(res?.error) || 'plugin_rpc_failed');
    if (res.value?.error)
      throw new Error(format(res.value.error) || 'plugin_rpc_failed');
    return res.value;
  };
  /**
   * @param {RpcResult} res
   * @param {string} label
   */
  const unwrapList = (res, label) => {
    if (res?.ok !== true)
      throw new Error(format(res?.error) || `${label}_failed`);
    if (!Array.isArray(res.value)) throw new Error(`${label}_invalid`);
    return res.value;
  };
  return {
    /** @param {string} packageName */
    async inspect(packageName) {
      const api = getPluginManager();
      if (!api || typeof api.listBundles !== 'function') return null;
      const [bundlesRes, pluginsRes] = await Promise.all([
        api.listBundles({}),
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
          error: format(live?.error ?? member?.error),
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
        error: format(row.error),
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
