import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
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

/** The host supplies the verified device/member or system-node identity.
 * A cached settings page cannot transfer an opt-in across identity changes.
 * @param {string} directory @param {()=>string|undefined} [owner] */
export function createNetworkPreferences(directory, owner = () => undefined) {
  /** @param {string|undefined} who @param {string} revision */
  const consent = (who, revision) =>
    who
      ? createHash('sha256')
          .update(JSON.stringify(['remote-agent-v1', who, revision]))
          .digest('hex')
      : null;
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
      const who = owner();
      const grant = saved.remoteAgent;
      const enabled =
        !!who &&
        grant?.version === 1 &&
        grant.scope === consent(who, receiveRevision) &&
        receiveRevision !== initialReceiveRevision &&
        Number.isSafeInteger(grant.since) &&
        grant.since > 0;
      return {
        revision: saved.revision,
        receiveConsent: consent(who, saved.revision),
        ...(enabled ? { consentSince: grant.since } : {}),
        receiveRevision:
          enabled || (!grant && !preferences.receiveMessages)
            ? receiveRevision
            : initialReceiveRevision,
        legacyAcceptNewConversations,
        preferences: validate({
          ...preferences,
          receiveMessages: enabled,
        }),
      };
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT')
        throw error;
      return {
        revision: '',
        receiveConsent: consent(owner(), ''),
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
        const write =
          /** @type {{revision:string,preferences:unknown,receiveConsent?:string}} */ (
            input
          );
        if (
          ![
            'preferences,revision',
            'preferences,receiveConsent,revision',
          ].includes(
            Object.keys(write ?? {})
              .sort()
              .join(','),
          ) ||
          typeof write.revision !== 'string'
        )
          throw new Error('invalidSettings');
        const preferences = validate(write.preferences);
        const before = await load();
        if (write.revision !== before.revision)
          throw new Error('networkPreferencesConflict');
        const who = owner();
        const enabling =
          preferences.receiveMessages && !before.preferences.receiveMessages;
        if (
          enabling &&
          (!who ||
            !before.receiveConsent ||
            write.receiveConsent !== before.receiveConsent)
        )
          throw new Error('networkPreferencesConflict');
        if (!enabling && Object.hasOwn(write, 'receiveConsent'))
          throw new Error('invalidSettings');
        if (before.receiveConsent !== consent(who, before.revision))
          throw new Error('networkPreferencesConflict');
        const revision = randomUUID();
        const receiveRevision =
          before.preferences.receiveMessages === preferences.receiveMessages
            ? before.receiveRevision
            : revision;
        const since = enabling ? Date.now() : before.consentSince;
        const result = {
          revision,
          receiveRevision,
          legacyAcceptNewConversations: before.legacyAcceptNewConversations,
          preferences,
        };
        // Keep the legacy flag off on disk, including on downgrade.
        const saved = {
          ...result,
          preferences: { ...preferences, receiveMessages: false },
          ...(preferences.receiveMessages
            ? {
                remoteAgent: {
                  version: 1,
                  scope: consent(who, receiveRevision),
                  since,
                },
              }
            : {}),
        };
        await mkdir(directory, { recursive: true });
        const temp = file + '.' + result.revision;
        try {
          await writeFile(temp, JSON.stringify(saved), {
            mode: 0o600,
            flag: 'wx',
          });
          if (owner() !== who) throw new Error('networkPreferencesConflict');
          await rename(temp, file);
        } finally {
          await rm(temp, { force: true });
        }
        return {
          ...result,
          receiveConsent: consent(who, revision),
          ...(preferences.receiveMessages ? { consentSince: since } : {}),
        };
      });
      tail = operation.then(
        () => {},
        () => {},
      );
      return operation;
    },
  };
}
