/* global AbortSignal */
import { setTimeout as delay } from 'node:timers/promises';
import { createHostAdapter } from '../host/adapter.js';
import { createKeyedMutex } from '../host/keyed-mutex.js';
import { formatAddress, parseAddress } from '../host/address.js';
import { parseStrictJson } from '../trust/jcs.js';
import { applyContactModel, resolveContactModel } from './contact-model.js';
import { MailboxError } from './client.js';

/** @param {{ctx:any,ledger:import('../host/ledger.js').Ledger,host:import('../host/adapter.js').HostPort,client:ReturnType<typeof import('./client.js').createMailboxClient>,registerLocal:Parameters<typeof createHostAdapter>[0]['network']['registerLocal'],preferences:NonNullable<import('../runtime-types.js').FullRuntimeOptions['networkPreferences']>,canReceive:()=>Promise<boolean>,bootId:string,current:()=>void,now?:()=>number}} options */
export function createContactReceiver({
  ctx,
  ledger,
  host,
  client,
  registerLocal,
  preferences,
  canReceive,
  bootId,
  current,
  now = Date.now,
}) {
  /** @type {Map<string,string>} */
  const version = new Map();
  /** @type {Map<string,number>} */
  const permits = new Map();
  /** @type {Map<string,number>} */
  const deadlines = new Map();
  const adapter = createHostAdapter({
    ledger: {
      ...ledger,
      update: (mutate) => ledger.update(mutate, current),
    },
    host: {
      ...host,
      async createSession(input) {
        return host.createSession({
          ...input,
          async beforeCreate() {
            if (!(await canReceive())) throw new Error('receive_none');
            current();
            const deadline = permits.get(input.id);
            if (!deadline || !(now() < deadline))
              throw new Error('network.contact_expired');
          },
        });
      },
    },
    network: {
      registerLocal,
      async admit() {
        throw new Error('contact assignment grants no execution permission');
      },
      async assignContact(input) {
        if (!(await canReceive())) throw new Error('receive_none');
        current();
        const address = input.assignedAddress;
        const local = ledger.peek().locals[address.local];
        const decision = version.get(input.contactId);
        if (!local?.registrationId || !decision)
          throw new Error('contact registration unavailable');
        const result = await client.request(
          client.frame('contact_assign', {
            boot_id: bootId,
            contact_id: input.contactId,
            assigned_address: address,
            registration_id: local.registrationId,
            creation_attempt_id: input.creationAttemptId,
            decision_version: decision,
          }),
          'assign_result',
        );
        current();
        const assigned = parseAddress(result.assigned_address, {
          realm: address.realm,
        });
        if (
          result.contact_id !== input.contactId ||
          formatAddress(assigned) !== formatAddress(address) ||
          !['assigned', 'existing'].includes(result.result) ||
          (result.creation_permit === true &&
            result.creation_attempt_id !== input.creationAttemptId)
        )
          throw new Error('invalid contact assignment');
        const contact = ledger.peek().contacts[input.contactId];
        if (result.creation_permit === true && contact?.hostSessionId) {
          permits.set(
            contact.hostSessionId,
            Math.min(
              Date.parse(result.server_auth?.not_after),
              deadlines.get(input.contactId) ?? 0,
            ),
          );
        }
        return {
          status: 'assigned',
          creationPermit: result.creation_permit === true,
        };
      },
    },
  });
  return async (/** @type {any} */ item) => {
    const message = item.message;
    const id = message.message_id;
    if (!(await canReceive())) throw new Error('receive_none');
    const settings = await preferences();
    const registry = ctx.workspaceRegistry;
    const existing = ledger.peek().contacts[id];
    const model = await resolveContactModel(
      ctx,
      existing ? existing.model : settings.model,
    );
    current();
    const workspace = existing?.cwd
      ? await registry?.resolveByPath(existing.cwd)
      : settings.workspace
        ? registry?.get(settings.workspace)
        : registry?.list()[0];
    if (!workspace?.path) throw new Error('contact workspace unavailable');
    await ledger.update((draft) => {
      draft.contacts[id] ??= {
        contactId: id,
        recipientId: item.recipients[0].recipient_id,
        from: message.from,
        threadId: message.thread_id,
        state: 'awaiting_session',
        local: null,
        hostSessionId: null,
        cwd: null,
        preset: null,
        creationAttemptId: null,
        ...(model ? { model } : {}),
      };
    }, current);
    version.set(id, item.contact.request_version);
    deadlines.set(id, Date.parse(message.expires_at));
    try {
      const opened = await adapter.openContactSession({
        contactId: id,
        cwd: workspace.path,
        preset: settings.preset || null,
      });
      if (opened.state !== 'session_ready' || !opened.local)
        throw new Error('contact session not ready');
      current();
      const binding = ledger.peek().bindings[opened.local];
      if (model && ledger.peek().contacts[id].model === model) {
        await applyContactModel(ctx, host, binding, model, current);
        current();
      }
      return binding;
    } finally {
      version.delete(id);
      deadlines.delete(id);
      const session = ledger.peek().contacts[id]?.hostSessionId;
      if (session) permits.delete(session);
    }
  };
}

/** @typedef {import('../../generated/network/SubmitRequest.js').SubmitRequest} SubmitRequest */
/** @param {{ledger: import('../host/ledger.js').Ledger, client:ReturnType<typeof import('./client.js').createMailboxClient>, bootId:string, current:()=>void,now?:()=>number}} options */
export function createContactRoutes({
  ledger,
  client,
  bootId,
  current,
  now = Date.now,
}) {
  const locks = createKeyedMutex();
  /** @param {SubmitRequest} request @param {any} submitted @param {AbortSignal|undefined} execution */
  async function waitForRoute(request, submitted, execution) {
    if (submitted && submitted.status !== 'contact_pending')
      throw new Error('invalid contact submission');
    const selector = submitted
      ? { contact_id: submitted.message_id }
      : {
          producer_epoch: request.idempotency.producer_epoch,
          producer_key: request.idempotency.key,
          response_deadline: request.response_deadline,
        };
    const deadline = AbortSignal.timeout(12000);
    const signal = execution
      ? AbortSignal.any([deadline, execution])
      : deadline;
    try {
      for (;;) {
        const reply = await client.request(
          client.frame('contact_route', {
            boot_id: bootId,
            ...selector,
            source_binding: request.source.source_binding,
          }),
          'contact_route_result',
          signal,
        );
        current();
        signal.throwIfAborted();
        if (
          submitted &&
          (reply.contact_id !== submitted.message_id ||
            reply.thread_id !== submitted.thread_id)
        )
          throw new Error('contact result differs from submission');
        if (reply.assigned_address !== null) {
          const address = parseAddress(reply.assigned_address, {
            realm: request.to.realm,
          });
          if (address.type !== 'session' || address.node !== request.to.node)
            throw new Error('contact result has an invalid address');
          return { target: formatAddress(address), thread: reply.thread_id };
        }
        await delay(1000, undefined, { signal });
      }
    } catch (error) {
      if (!deadline.aborted || execution?.aborted) throw error;
      // Only the control frame was submitted. The caller can explicitly retry
      // its text; background recovery must not turn this error into delivery.
      throw Object.assign(new Error('network.contact_pending'), {
        code: 'network.contact_pending',
        retryable: true,
      });
    }
  }
  return {
    /** @param {SubmitRequest} request @param {string} bindingId @param {boolean} newConversation @param {AbortSignal|undefined} signal @param {(request:SubmitRequest)=>Promise<any>} send @param {string} [operation] @param {string} [inputDigest] */
    resolve(
      request,
      bindingId,
      newConversation,
      signal,
      send,
      operation,
      inputDigest,
    ) {
      return locks.run(bindingId + '/' + request.to.node, async () => {
        current();
        signal?.throwIfAborted();
        const durable = ledger.peek().durable;
        const entries = durable?.submissions ?? {};
        const records = Object.values(entries);
        const pinned = operation ? durable?.routes?.[operation] : undefined;
        if (
          pinned &&
          (pinned.inputDigest !== inputDigest ||
            entries[pinned.key]?.bindingId !== bindingId)
        )
          throw Object.assign(new Error('network.conflict'), {
            code: 'network.conflict',
          });
        const own =
          operation &&
          records.find(
            (saved) =>
              saved.bindingId === bindingId &&
              saved.operation === operation &&
              saved.request.kind === 'first_contact',
          );
        const previous =
          own ||
          (pinned && entries[pinned.key]) ||
          (newConversation
            ? undefined
            : records
                .reverse()
                .find(
                  (saved) =>
                    saved.bindingId === bindingId &&
                    !saved.failure &&
                    saved.recovery !== 'cancelled' &&
                    saved.recovery !== 'manual' &&
                    saved.request.kind === 'first_contact' &&
                    saved.request.to.node === request.to.node &&
                    saved.request.to.realm === request.to.realm,
                ));
        if (previous) {
          if (!own && !pinned && operation && inputDigest) {
            const key = Object.keys(entries).find(
              (k) => entries[k] === previous,
            );
            if (!key) throw new Error('network.conflict');
            await ledger.update((draft) => {
              if (!draft.durable || draft.durable.routes?.[operation])
                throw new Error('network.conflict');
              (draft.durable.routes ??= {})[operation] = { key, inputDigest };
            }, current);
            current();
            signal?.throwIfAborted();
          }
          const submitted = previous.result
            ? parseStrictJson(Buffer.from(previous.result))
            : previous.recovery !== 'lookup' && now() < previous.expiresAt
              ? await send(previous.request)
              : null;
          try {
            return await waitForRoute(previous.request, submitted, signal);
          } catch (error) {
            // A signed terminal rejection proves this control cannot create
            // a session. Only the current explicit send may open a new one.
            if (
              own ||
              !(error instanceof MailboxError) ||
              error.code !== 'network.contact_denied'
            )
              throw error;
          }
        }
        /** @type {SubmitRequest} */
        const contact = {
          ...request,
          body: { subtype: 'text', text: '' },
          // The absolute deadline is 30 seconds. Allow slight clock skew when
          // the platform compares it to the maximum relative TTL.
          ttl: 35,
          response_deadline: new Date(Math.floor(now() / 1000) * 1000 + 30000)
            .toISOString()
            .replace('.000Z', 'Z'),
        };
        current();
        signal?.throwIfAborted();
        return waitForRoute(contact, await send(contact), signal);
      });
    },
  };
}
