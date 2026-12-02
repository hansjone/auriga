// Native inventory is read-only and independent of cloud installation receipts.
// Never publish source URLs, filesystem roots, skill bodies or credentials.
/** @param {{pluginHost?:any,host?:any,privateSkills?:any}} options */
export async function localInventory(options) {
  /** @type {any[]} */ const localResources = [];
  const availability = { plugins: 'unknown', skills: 'unknown' };
  try {
    const rows = await options.pluginHost.list();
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
    const observed = await options.host.list();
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
    if (options.privateSkills?.list) {
      for (const row of await options.privateSkills.list()) {
        if (!skills.has(row.name))
          skills.set(
            row.name,
            project({ ...row, provider: 'private' }, 'skill'),
          );
      }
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
  const name =
    kind === 'plugin'
      ? (value.manifest?.plugin?.packageName ??
        value.packageName ??
        value.market?.packageName ??
        value.name)
      : (value.manifest?.name ?? value.name);
  if (!name || !['plugin', 'skill'].includes(kind)) return { state: 'unknown' };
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
