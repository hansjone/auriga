export const inventoryTtl = 7000;

// Keep authority and paths private to the scan that produced the public row.
/** @type {WeakMap<object,any>} */
const pluginEvidence = new WeakMap();
/** @param {object} item */
export const inventoryPluginEvidence = (item) => pluginEvidence.get(item);

/** @param {Awaited<ReturnType<typeof localInventory>>} snapshot */
export function inventoryComplete(snapshot) {
  return (
    snapshot.localInventory.plugins === 'available' &&
    snapshot.localInventory.skills === 'available'
  );
}

/** Short-lived read snapshot. An invalidated read cannot repopulate the cache.
 * @template T
 * @param {(refresh:boolean)=>Promise<T>} load
 * @param {()=>number} [now]
 * @param {(value:T)=>boolean} [cacheable] */
export function inventoryReader(load, now = Date.now, cacheable = () => true) {
  /** @type {Promise<T> | undefined} */ let pending;
  /** @type {T | undefined} */ let value;
  /** @type {T | undefined} */ let stale;
  let expires = 0;
  /** @param {boolean} refresh */
  const start = (refresh) => {
    const read = Promise.resolve()
      .then(() => load(refresh))
      .then((snapshot) => {
        if (pending === read && cacheable(snapshot)) {
          value = stale = snapshot;
          expires = now() + inventoryTtl;
        }
        return snapshot;
      })
      .finally(() => {
        if (pending === read) pending = undefined;
      });
    pending = read;
    return read;
  };
  return {
    /** @param {boolean} [refresh] @param {{staleWhileRevalidate?:boolean}} [options] */
    read(refresh = false, options = {}) {
      if (!refresh && value && now() < expires) return Promise.resolve(value);
      if (!refresh && options.staleWhileRevalidate && stale) {
        if (!pending) void start(false).catch(() => {});
        return Promise.resolve(stale);
      }
      if (pending) return pending;
      value = undefined;
      return start(refresh);
    },
    invalidate() {
      value = stale = pending = undefined;
      expires = 0;
    },
  };
}

// Native inventory is read-only and independent of cloud installation receipts.
// Never publish source URLs, filesystem roots, skill bodies or credentials.
/** @param {{pluginHost?:any,host?:any,privateSkills?:any,refresh?:boolean}} options */
export async function localInventory(options) {
  /** @type {any[]} */ const localResources = [];
  const availability = { plugins: 'unknown', skills: 'unknown' };
  // These read-only sources are independent. Preserve native skill precedence
  // when merging, but do not make each discovery wait for the previous one.
  const [plugins, nativeSkills, privateSkills] = await Promise.allSettled([
    (async () =>
      options.pluginHost.snapshot
        ? options.pluginHost.snapshot(options.refresh)
        : { resources: await options.pluginHost.list(options.refresh) })(),
    (async () => options.host.list())(),
    (async () =>
      options.privateSkills?.list ? options.privateSkills.list() : [])(),
  ]);
  /** @type {string[]|undefined} */ let unknownPlugins;
  try {
    if (plugins.status === 'rejected') throw plugins.reason;
    const { resources: rows, unknownPlugins: unknown } = plugins.value;
    if (!Array.isArray(rows)) throw new Error('invalid inventory');
    for (const row of rows) {
      if (typeof row?.name !== 'string') throw new Error('invalid inventory');
      const item = project(row, 'plugin');
      const actual = plugins.value.lookup?.(row.name, true);
      if (
        actual?.owned &&
        actual.source &&
        actual.sourceId &&
        !actual.development
      ) {
        item.nativeSourceId = actual.sourceId;
        pluginEvidence.set(item, actual);
      }
      localResources.push(item);
    }
    availability.plugins = 'available';
    if (unknown?.length) unknownPlugins = unknown;
  } catch {
    /* Missing observation is not proof of absence. */
  }
  const skills = new Map();
  try {
    if (nativeSkills.status === 'rejected') throw nativeSkills.reason;
    const observed = nativeSkills.value;
    const rows = Array.isArray(observed) ? observed : observed.skills;
    if (!Array.isArray(rows)) throw new Error('invalid inventory');
    for (const row of rows) {
      if (typeof row?.name !== 'string') throw new Error('invalid inventory');
      skills.set(row.name, project(row, 'skill'));
    }
    availability.skills =
      Array.isArray(observed) || observed.complete === true
        ? 'available'
        : 'unknown';
  } catch {
    /* Keep private entries independently observable. */
  }
  try {
    if (privateSkills.status === 'rejected') throw privateSkills.reason;
    for (const row of privateSkills.value) {
      if (!skills.has(row.name))
        skills.set(row.name, project({ ...row, provider: 'private' }, 'skill'));
    }
  } catch {
    availability.skills = 'unknown';
  }
  localResources.push(...skills.values());
  localResources.sort((a, b) => a.id.localeCompare(b.id));
  return {
    localResources,
    localInventory: availability,
    ...(unknownPlugins && { unknownPlugins }),
  };
}
/** @param {any} row @param {'plugin'|'skill'} kind */
function project(row, kind) {
  /** @type {any} */ const result = {
    id: kind + ':' + row.name,
    kind,
    name: row.name,
    state: 'installed',
  };
  for (const key of ['version', 'description', 'provider'])
    if (typeof row[key] === 'string') result[key] = row[key];
  for (const key of ['enabled', 'active'])
    if (typeof row[key] === 'boolean') result[key] = row[key];
  return result;
}
/** Observe native package identity from manifest or catalog list summary.
 * @param {any} value @param {any} snapshot @param {Map<string, any>} [byId] */
export function localObservation(value, snapshot, byId) {
  const kind = value.kind ?? value.manifest?.kind;
  const packageName =
    value.manifest?.plugin?.packageName ??
    value.packageName ??
    value.market?.packageName;
  const name =
    kind === 'plugin' ? packageName : (value.manifest?.name ?? value.name);
  if (!name || !['plugin', 'skill'].includes(kind)) return { state: 'unknown' };
  if (kind === 'plugin' && snapshot.unknownPlugins?.includes(name))
    return { state: 'unknown' };
  // A legacy market slug is not a scoped npm identity. When either match is
  // possible, only a manifest or explicit packageName can resolve it.
  if (
    kind === 'plugin' &&
    !packageName &&
    typeof name === 'string' &&
    snapshot.localResources.some(
      (/** @type {any} */ item) =>
        item.kind === kind &&
        item.name !== name &&
        item.name.split('/').pop() === name.split('/').pop(),
    )
  )
    return { state: 'unknown' };
  const row = byId
    ? byId.get(kind + ':' + name)
    : snapshot.localResources.find(
        (/** @type {any} */ item) => item.kind === kind && item.name === name,
      );
  if (!row)
    return snapshot.localInventory[kind === 'plugin' ? 'plugins' : 'skills'] ===
      'available'
      ? { state: 'not_installed', installed: false }
      : { state: 'unknown' };
  return {
    state: 'installed',
    installed: true,
    ...(row.version !== undefined ? { version: row.version } : {}),
    ...(row.enabled !== undefined ? { enabled: row.enabled } : {}),
    ...(row.active !== undefined ? { active: row.active } : {}),
  };
}
