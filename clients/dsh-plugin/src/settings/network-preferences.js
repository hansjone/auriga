import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const limits = {
  publicId: 80,
  displayName: 120,
  department: 120,
  clientLabel: 80,
  description: 480,
  preset: 160,
  workspace: 160,
  model: 240,
};

/** @typedef {{publicId:string,displayName:string,department:string,clientLabel:string,description:string,preset:string,workspace:string,model:string,receiveMessages:boolean}} NetworkPreferences */
const defaults = {
  publicId: '',
  displayName: '',
  department: '',
  clientLabel: '',
  description: '',
  preset: '',
  workspace: '',
  model: '',
  receiveMessages: false,
};
const initialReceiveRevision = 'initial';

/** @param {unknown} input @returns {NetworkPreferences} */
function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalidSettings');
  const value = /** @type {Record<string, unknown>} */ (input);
  if (
    Object.keys(value).length !== Object.keys(defaults).length ||
    typeof value.receiveMessages !== 'boolean'
  )
    throw new Error('invalidSettings');
  const result = {
    ...defaults,
    receiveMessages: value.receiveMessages,
  };
  for (const [field, maxLength] of Object.entries(limits)) {
    const key = /** @type {keyof typeof limits} */ (field);
    const text = value[key];
    if (
      !Object.hasOwn(value, key) ||
      typeof text !== 'string' ||
      text.length > maxLength ||
      [...text].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      })
    )
      throw new Error('invalidSettings');
    result[key] = text.trim();
  }
  return result;
}

/** Settings use their own revision and file, independent of platform login.
 * @param {string} directory */
export function createNetworkPreferences(directory) {
  const file = join(directory, 'network-preferences.json');
  let tail = Promise.resolve();
  const load = async () => {
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (typeof saved.revision !== 'string' || !saved.revision)
        throw new Error('networkPreferencesUnavailable');
      const receiveRevision = saved.receiveRevision ?? initialReceiveRevision;
      if (
        typeof receiveRevision !== 'string' ||
        !/^[a-z0-9-]{1,64}$/.test(receiveRevision)
      )
        throw new Error('networkPreferencesUnavailable');
      // The old preference was enabled even for users who never opted in.
      const preferences = { ...saved.preferences };
      const legacyAcceptNewConversations =
        (saved.legacyAcceptNewConversations ??
          preferences.acceptNewConversations) !== false;
      delete preferences.acceptNewConversations;
      return {
        revision: saved.revision,
        receiveRevision,
        legacyAcceptNewConversations,
        preferences: validate({
          receiveMessages: false,
          ...preferences,
        }),
      };
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT')
        throw error;
      return {
        revision: '',
        receiveRevision: initialReceiveRevision,
        legacyAcceptNewConversations: true,
        preferences: { ...defaults },
      };
    }
  };
  return {
    load,
    /** @param {unknown} input */
    save(input) {
      const operation = tail.then(async () => {
        const write = /** @type {{revision:string,preferences:unknown}} */ (
          input
        );
        if (
          Object.keys(write ?? {})
            .sort()
            .join(',') !== 'preferences,revision' ||
          typeof write.revision !== 'string'
        )
          throw new Error('invalidSettings');
        const preferences = validate(write.preferences);
        const before = await load();
        if (write.revision !== before.revision)
          throw new Error('networkPreferencesConflict');
        const revision = randomUUID();
        const receiveRevision =
          before.preferences.receiveMessages === preferences.receiveMessages
            ? before.receiveRevision
            : revision;
        const result = {
          revision,
          receiveRevision,
          legacyAcceptNewConversations: before.legacyAcceptNewConversations,
          preferences,
        };
        await mkdir(directory, { recursive: true });
        const temp = file + '.' + result.revision;
        try {
          await writeFile(temp, JSON.stringify(result), {
            mode: 0o600,
            flag: 'wx',
          });
          await rename(temp, file);
        } finally {
          await rm(temp, { force: true });
        }
        return result;
      });
      tail = operation.then(
        () => {},
        () => {},
      );
      return operation;
    },
  };
}
