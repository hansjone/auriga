import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fail, uuid, validText } from './mail-service.js';

/** Keep consent separate from message metadata. Never persist mail bodies or names.
 * @param {string} directory @param {any} user */
export function mailState(directory, user) {
  if (!user?.tenantId || !user.ownerId) fail('common.unauthenticated');
  const partition = createHash('sha256')
    .update(JSON.stringify([user.tenantId, user.ownerId, user.providerId]))
    .digest('hex');
  const root = join(directory, partition);
  /** @param {string} key */
  function load(key) {
    try {
      return readFileSync(join(root, key), 'utf8');
    } catch (error) {
      if (/** @type {any} */ (error).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  /** @param {string} key @param {string} value */
  function save(key, value) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const tmp = join(root, randomUUID() + '.tmp');
    try {
      writeFileSync(tmp, value, { flag: 'wx', mode: 0o600 });
      renameSync(tmp, join(root, key));
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  /** @param {string} id */
  function key(id) {
    if (!uuid(id)) fail();
    return id.toLowerCase();
  }
  return {
    consent: () => load('assistant'),
    /** @param {boolean} enabled */
    authorize(enabled) {
      save('assistant', enabled ? randomUUID() : 'off');
    },
    /** @param {string} id @param {string} value */
    mark(id, value) {
      save(key(id), value);
    },
    /** @param {any} item */
    decorate(item) {
      if (item.recipientId === user.ownerId) {
        const status = load(key(item.id));
        const handling =
          status && ['done', 'ignored', 'pending', 'replied'].includes(status)
            ? status
            : item.autoReplied
              ? 'replied'
              : 'pending';
        return { ...item, handling };
      }
      if (item.replyTo && !load(key(item.replyTo)))
        save(key(item.replyTo), 'replied');
      const session = item.viaAgent && load('sent-' + key(item.id));
      return validText(session, 512)
        ? { ...item, agentSession: session }
        : item;
    },
    /** @param {string} id @param {string} session */
    audit(id, session) {
      save('sent-' + key(id), session);
    },
  };
}
