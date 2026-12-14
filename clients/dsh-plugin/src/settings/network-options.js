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

/** @param {any} ctx @param {boolean} pinned */
export async function networkOptions(ctx, pinned) {
  /** @param {()=>Promise<Choice[]>} read */
  async function list(read) {
    let timer;
    try {
      return await Promise.race([
        read(),
        new Promise((_, reject) => {
          timer = setTimeout(reject, 4000);
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  const [preset, workspace, model] = await Promise.all([
    list(async () =>
      (await ctx.agentPresets.list())
        .filter(valid)
        .map((/** @type {any} */ row) => ({
          value: row.id,
          label: row.name || row.id,
        })),
    ),
    pinned
      ? []
      : list(async () =>
          ctx.workspaceRegistry
            .list()
            .filter(valid)
            .map((/** @type {any} */ row) => ({
              value: row.id,
              label: row.title || row.id,
            })),
        ),
    pinned
      ? []
      : list(async () => {
          const { groups } = await ctx.sessionController.modelCatalog();
          return groups.filter(valid).flatMap((/** @type {any} */ group) =>
            group.models.filter(valid).map((/** @type {any} */ row) => ({
              value: JSON.stringify([group.id, row.id]),
              label: (group.name || group.id) + ' / ' + (row.name || row.id),
            })),
          );
        }),
  ]);
  return { preset, workspace, model };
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
  if (input !== undefined) {
    if (
      !input?.preferences ||
      (!editable &&
        Object.keys(personal).some((k) => input.preferences[k] !== ''))
    )
      throw new Error('invalidSettings');
    if (input.revision !== saved.revision)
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
    if (pinned && !editable) {
      // Preserve a system card during a temporary loss of its operator role.
      const preferences = { ...input.preferences };
      for (const key of Object.keys(personal))
        preferences[key] = saved.preferences[key];
      const result = await store.save({ ...input, preferences });
      return { ...result, preferences: { ...result.preferences, ...personal } };
    }
    return store.save(input);
  }
  const options = await networkOptions(ctx, pinned);
  if (editable !== canEdit()) throw new Error('networkPreferencesConflict');
  return {
    ...saved,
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
