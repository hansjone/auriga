/** Fixed product route, served entirely by the existing DSH pi-ai plugin.
 * This module never reads, writes, or serializes an API key. */
export const MODEL_CREDENTIAL_REF = 'AURIGA_MODEL_API_KEY';

/** One bounded startup migration through DSH's public CAS/atomic settings API.
 * Never copy a personal provider dictionary into a command-line overlay. */
export async function ensureNativeProvider(settings, defaults = {}) {
  if (!defaults.platformOrigin) return 'unbound';
  if (
    typeof settings?.describe !== 'function' ||
    typeof settings?.mutate !== 'function'
  )
    return 'unavailable';
  try {
    const provider = nativeProviderPatch([{ id: 'llm-pi-ai' }], defaults).config
      .providers.auriga;
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = (await settings.describe({ redactSecrets: true })).find(
        (item) => item.ns === 'llm-pi-ai',
      );
      if (!row || !Number.isInteger(row.revision)) return 'unavailable';
      if (Object.hasOwn(row.value?.providers ?? {}, 'auriga')) return 'present';
      try {
        await settings.mutate(
          'llm-pi-ai',
          [{ op: 'set', path: ['providers', 'auriga'], value: provider }],
          row.revision,
        );
        return 'added';
      } catch (error) {
        if (error?.name !== 'SettingsConflictError') return 'unavailable';
      }
    }
  } catch {
    // Fixed result only: configuration errors can carry secret field values.
  }
  return 'unavailable';
}

export function nativeProviderPatch(entries, defaults = {}) {
  // The release binding seeds a normal editable DSH provider default.
  const raw = defaults.platformOrigin;
  if (!raw) return undefined;
  const origin = new URL(raw);
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    (origin.pathname !== '/' && origin.pathname !== '')
  )
    throw new Error('invalid native model platform origin');
  const native = entries.find((row) => row.id === 'llm-pi-ai');
  if (!native) throw new Error('Desktop requires the native llm-pi-ai entry');
  const providers = native.config?.providers ?? {};
  if (!providers || typeof providers !== 'object' || Array.isArray(providers))
    throw new Error('invalid native model provider configuration');
  return {
    id: 'llm-pi-ai',
    disabled: false,
    config: {
      ...native.config,
      // Copy existing bundle defaults before adding the product route.
      // This is safe even for loaders that replace dictionary-valued fields.
      providers: {
        ...providers,
        auriga: {
          displayName: 'Auriga',
          api: 'openai-completions',
          baseURL: `${origin.origin}/ai/v1`,
          apiKeyEnv: MODEL_CREDENTIAL_REF,
          models: [{ id: 'auriga' }],
        },
      },
    },
  };
}
