import { Buffer } from 'node:buffer';
import { TextDecoder } from 'node:util';

/** @param {string} [code] @returns {never} */
export function fail(code = 'common.validation_failed') {
  throw Object.assign(new Error(code), { code });
}
/** @param {any} v @param {string[]} allowed */
export function fields(v, allowed) {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !allowed.includes(k))
  )
    fail();
}
/** @param {any} v @param {number} max */
export function validText(v, max) {
  return (
    typeof v === 'string' &&
    !!v.trim() &&
    !v.includes('\0') &&
    !/[\ud800-\udfff]/u.test(v) &&
    Array.from(v).length <= max
  );
}
/** @param {any} v */
export function uuid(v) {
  return (
    typeof v === 'string' &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(v)
  );
}
/** @param {any} error */
export function mailError(error) {
  const states = new Map([
    ['common.validation_failed', 400],
    ['common.unauthenticated', 401],
    ['common.forbidden', 403],
    ['common.not_found', 404],
    ['common.conflict', 409],
    ['common.rate_limited', 429],
  ]);
  const code = states.has(error?.code) ? error.code : 'common.unavailable';
  return { code, status: states.get(code) ?? 503 };
}

/** The broker validates the fixed request/response schemas. Recheck the
 * viewer on both sides of every asynchronous identity/IPC boundary.
 * @param {any} broker @param {string} ownerId @param {()=>void} check */
export function mailbox(broker, ownerId, check) {
  const options = {
    onDispatch(/** @type {()=>void} */ fence) {
      check();
      fence();
    },
  };
  /** @param {Promise<any>} pending */
  async function receive(pending) {
    const result = await pending;
    check();
    if (result.statusCode !== 200 || !result.body) fail('common.unavailable');
    return result.body;
  }
  /** @param {any} item @param {string} folder */
  function verify(item, folder) {
    const incoming = folder === 'inbox';
    if (
      (incoming ? item.recipientId : item.senderId) !== ownerId ||
      (incoming ? item.senderId : item.recipientId) === ownerId ||
      (!incoming &&
        (item.readAt !== undefined || item.autoReplied !== undefined))
    )
      fail('common.forbidden');
  }
  return {
    /** @param {string} action @param {any} input
     * @param {{requestId:string,sessionId:string}} [agent] */
    async perform(action, input, agent) {
      check();
      if (action === 'unread') {
        fields(input, []);
        const result = await receive(
          broker.call('listMail', { folder: 'inbox', limit: 1 }, options),
        );
        return { unreadCount: result.unreadCount };
      }
      if (action === 'list' || action === 'contacts') {
        const contacts = action === 'contacts';
        fields(input, [contacts ? 'query' : 'folder', 'cursor']);
        if (
          (input.cursor !== undefined && !validText(input.cursor, 128)) ||
          (contacts
            ? input.query !== undefined && !validText(input.query, 100)
            : !['inbox', 'sent'].includes(input.folder))
        )
          fail();
        const params = { ...input, limit: 20 };
        if (contacts)
          return receive(broker.call('listMailContacts', params, options));
        const rows = await receive(broker.call('listMail', params, options));
        for (const item of rows.items) verify(item, input.folder);
        return rows;
      }
      if (action === 'read') {
        fields(input, ['id', 'folder']);
        if (!uuid(input.id) || !['inbox', 'sent'].includes(input.folder))
          fail();
        const body = {
          id: input.id,
          ...(agent ? { markRead: false } : {}),
        };
        const item = await receive(broker.call('readMail', { body }, options));
        if (item.id !== input.id) fail('common.forbidden');
        verify(item, input.folder);
        return item;
      }
      if (action !== 'send') return fail();
      fields(input, [
        'recipientId',
        'subject',
        'text',
        'replyTo',
        ...(agent ? [] : ['requestId']),
      ]);
      const requestId = agent?.requestId ?? input.requestId;
      if (
        !uuid(requestId) ||
        !uuid(input.recipientId) ||
        input.recipientId.toLowerCase() === ownerId.toLowerCase() ||
        !validText(input.subject, 160) ||
        /[\r\n]/.test(input.subject) ||
        !validText(input.text, 8000) ||
        (input.replyTo !== undefined && !uuid(input.replyTo))
      )
        fail();
      const body = {
        ...input,
        requestId,
        ...(agent ? { viaAgent: true } : {}),
      };
      return receive(broker.call('sendMail', { body }, options));
    },
  };
}

/** Only invoked after native owner admission and same-origin checks.
 * @param {any} runtime @param {Function} json */
export function createMailRoutes(runtime, json) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    try {
      const user = runtime.resolve(req);
      if (!user) fail('common.unauthenticated');
      if (req.method !== 'POST' || !runtime.checkCsrf(req))
        fail('common.forbidden');
      if (
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json'
      )
        fail();
      let size = 0;
      const parts = [];
      for await (const part of req) {
        if ((size += part.length) > 65536) fail();
        parts.push(part);
      }
      /** @type {any} */ let value;
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(
          Buffer.concat(parts),
        );
        value = JSON.parse(raw);
        // Only the local client emits these compact envelopes. Reject duplicate keys.
        if (JSON.stringify(value) !== raw) fail();
      } catch {
        fail();
      }
      fields(value, ['generation', 'input']);
      function check() {
        if (
          !runtime.mailAvailable ||
          runtime.resolve(req) !== user ||
          !value.generation ||
          runtime.catalogGeneration() !== value.generation ||
          !runtime.checkCsrf(req)
        )
          fail('common.unauthenticated');
      }
      check();
      const action = req.url.slice('/auriga/shell/mail/'.length);
      const output = await runtime.mailAgents.perform(
        user,
        check,
        action,
        value.input,
      );
      check();
      return json(res, 200, output);
    } catch (error) {
      const { status, code } = mailError(error);
      return json(res, status, { code });
    }
  };
}
