/** Short-lived, host-local display snapshot. Never cache an authorization decision,
 * cloud receipt or a failed/partial discovery. Invalidated reads cannot repopulate it.
 * @param {()=>ReturnType<typeof localInventory>} load @param {()=>number} [now] */
export function inventoryReader(load, now = Date.now) {
  /** @type {ReturnType<typeof localInventory> | undefined} */ let pending;
  /** @type {Awaited<ReturnType<typeof localInventory>> | undefined} */ let value;
  let expires = 0;
  return {
    read(refresh = false) {
      if (pending) return pending;
      if (!refresh && value && now() < expires) return Promise.resolve(value);
      value = undefined;
      const read = Promise.resolve()
        .then(load)
        .then((snapshot) => {
          if (
            pending === read &&
            snapshot.localInventory.plugins === 'available' &&
            snapshot.localInventory.skills === 'available'
          ) {
            value = snapshot;
            expires = now() + 30000;
          }
          return snapshot;
        })
        .finally(() => {
          if (pending === read) pending = undefined;
        });
      pending = read;
      return read;
    },
    invalidate() {
      value = pending = undefined;
    },
  };
}

// Native inventory is read-only and independent of cloud installation receipts.
// Never publish source URLs, filesystem roots, skill bodies or credentials.
/** @param {{pluginHost?:any,host?:any,privateSkills?:any}} options */
export async function localInventory(options) {
  /** @type {any[]} */ const localResources = [];
  const availability = { plugins: 'unknown', skills: 'unknown' };
  // These read-only sources are independent. Preserve native skill precedence
  // when merging, but do not make each discovery wait for the previous one.
  const [plugins, nativeSkills, privateSkills] = await Promise.allSettled([
    (async () => options.pluginHost.list())(),
    (async () => options.host.list())(),
    (async () =>
      options.privateSkills?.list ? options.privateSkills.list() : [])(),
  ]);
  try {
    if (plugins.status === 'rejected') throw plugins.reason;
    const rows = plugins.value;
    if (!Array.isArray(rows)) throw new Error('invalid inventory');
    for (const row of rows) {
      if (typeof row?.name !== 'string') throw new Error('invalid inventory');
      localResources.push(project(row, 'plugin'));
    }
    availability.plugins = 'available';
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
  return { localResources, localInventory: availability };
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
 * @param {any} value @param {any} snapshot */
export function localObservation(value, snapshot) {
  const kind = value.kind ?? value.manifest?.kind;
  const packageName =
    value.manifest?.plugin?.packageName ??
    value.packageName ??
    value.market?.packageName;
  const name =
    kind === 'plugin'
      ? (packageName ?? value.name)
      : (value.manifest?.name ?? value.name);
  if (!name || !['plugin', 'skill'].includes(kind)) return { state: 'unknown' };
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
  const row = snapshot.localResources.find(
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
