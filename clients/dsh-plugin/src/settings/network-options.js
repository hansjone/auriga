import { logEvent } from '../observability/index.js';

/** @typedef {{value:string,label:string}} Choice */
/** @param {any} row */
function valid(row) {
  return (
    typeof row?.id === 'string' &&
    row.id.trim() === row.id &&
    row.id &&
    !row.broken
  );
}

/** Dedicated hosts already inject the catalogs on their own context. Desktop
 * settings resolve a separate active binding for each optional dependency.
 * @param {any} ctx @param {boolean} pinned */
export async function networkOptions(ctx, pinned) {
  const current = typeof ctx === 'function' ? ctx : () => ctx;
  const timeout = Symbol();
  /** @param {string} name @param {(service:any)=>Promise<Choice[]>} read */
  async function list(name, read) {
    const start = Date.now();
    const unavailable = (/** @type {string} */ reason) => {
      logEvent('WARN', 'Network settings catalog unavailable', {
        catalog: name,
        reason,
        duration_ms: Date.now() - start,
      });
      return null;
    };
    let timer;
    try {
      const binding = current(name);
      const service = binding?.[name];
      if (!service) return unavailable('missing');
      const choices = await Promise.race([
        read(service),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(timeout), 4000);
        }),
      ]);
      // A sibling read may still be pending when this service unloads.
      return () =>
        current(name) === binding ? choices : unavailable('reloaded');
    } catch (error) {
      return unavailable(error === timeout ? 'timeout' : 'error');
    } finally {
      clearTimeout(timer);
    }
  }
  const [preset, workspace, model] = await Promise.all([
    list('agentPresets', async (service) =>
      (await service.list()).filter(valid).map((/** @type {any} */ row) => ({
        value: row.id,
        label: row.name || row.id,
      })),
    ),
    pinned
      ? () => []
      : list('workspaceRegistry', async (service) =>
          service
            .list()
            .filter(valid)
            .map((/** @type {any} */ row) => ({
              value: row.id,
              label: row.title || row.id,
            })),
        ),
    pinned
      ? () => []
      : list('sessionController', async (service) => {
          const { groups } = await service.modelCatalog();
          return groups.filter(valid).flatMap((/** @type {any} */ group) =>
            group.models.filter(valid).map((/** @type {any} */ row) => ({
              value: JSON.stringify([group.id, row.id]),
              label: (group.name || group.id) + ' / ' + (row.name || row.id),
            })),
          );
        }),
  ]);
  return {
    preset: preset?.() ?? null,
    workspace: workspace?.() ?? null,
    model: model?.() ?? null,
  };
}

const personal = {
  displayName: '',
  publicId: '',
  department: '',
  clientLabel: '',
  description: '',
};

/** Only a host-designated system agent owns a writable directory profile.
 * @param {any} store @param {any} ctx @param {any} input @param {boolean} pinned @param {()=>boolean} canEdit */
async function networkForm(store, ctx, input, pinned, canEdit) {
  const saved = await store.load();
  const editable = canEdit();
  const revisionOf = (/** @type {any} */ value) =>
    store.formRevision?.(value) ?? value.revision;
  if (input !== undefined) {
    if (
      !input?.preferences ||
      (!editable &&
        Object.keys(personal).some((k) => input.preferences[k] !== ''))
    )
      throw new Error('invalidSettings');
    if (input.revision !== revisionOf(saved))
      throw new Error('networkPreferencesConflict');
    const changed = ['preset', 'workspace', 'model'].filter(
      (k) =>
        input.preferences[k] !== '' &&
        input.preferences[k] !== saved.preferences[k],
    );
    if (changed.length) {
      const options = await networkOptions(ctx, pinned);
      for (const key of changed) {
        if (
          !options[/** @type {keyof typeof options} */ (key)]?.some(
            (/** @type {Choice} */ o) => o.value === input.preferences[key],
          )
        )
          throw new Error('invalidSettings');
      }
    }
    if (editable !== canEdit()) throw new Error('networkPreferencesConflict');
    // Only the optional capability summary is writable for a personal card.
    const preferences = { ...input.preferences };
    if (!editable)
      for (const key of Object.keys(personal))
        preferences[key] = saved.preferences[key];
    const result = await store.save(
      { ...input, preferences, revision: saved.revision },
      input.revision,
    );
    if (editable !== canEdit()) throw new Error('networkPreferencesConflict');
    return {
      ...result,
      revision: revisionOf(result),
      preferences: { ...result.preferences, ...(editable ? {} : personal) },
    };
  }
  const options = await networkOptions(ctx, pinned);
  if (editable !== canEdit()) throw new Error('networkPreferencesConflict');
  return {
    ...saved,
    revision: revisionOf(saved),
    options,
    editable,
    preferences: { ...saved.preferences, ...(editable ? {} : personal) },
  };
}

/** @param {any} store @param {any} ctx @param {()=>boolean} [systemRole] */
export function networkSettingsForm(store, ctx, systemRole) {
  const canEdit = systemRole ?? (() => false);
  return {
    load: () => networkForm(store, ctx, undefined, !!systemRole, canEdit),
    save: (/** @type {unknown} */ input) =>
      networkForm(store, ctx, input, !!systemRole, canEdit),
  };
}
