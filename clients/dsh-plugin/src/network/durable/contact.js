import { setTimeout as delay } from 'node:timers/promises';
import { createHostAdapter } from '../host/adapter.js';
import { createKeyedMutex } from '../host/keyed-mutex.js';
import { formatAddress, parseAddress } from '../host/address.js';
import { parseStrictJson } from '../trust/jcs.js';

/** @param {{ctx:any,ledger:import('../host/ledger.js').Ledger,host:import('../host/adapter.js').HostPort,client:ReturnType<typeof import('./client.js').createMailboxClient>,registerLocal:Parameters<typeof createHostAdapter>[0]['network']['registerLocal'],preferences:NonNullable<import('../runtime-types.js').FullRuntimeOptions['networkPreferences']>,canReceive:()=>Promise<boolean>,bootId:string,current:()=>void}} options */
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
}) {
  /** @type {Map<string,string>} */
  const version = new Map();
  const adapter = createHostAdapter({
    ledger: {
      ...ledger,
      update: (mutate) => ledger.update(mutate, current),
    },
    host: {
      ...host,
      async createSession(input) {
        if (!(await canReceive())) throw new Error('receive_none');
        current();
        return host.createSession(input);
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
      };
    }, current);
    version.set(id, item.contact.request_version);
    try {
      const opened = await adapter.openContactSession({
        contactId: id,
        cwd: workspace.path,
        preset: settings.preset || null,
      });
      if (opened.state !== 'session_ready' || !opened.local)
        throw new Error('contact session not ready');
      const binding = ledger.peek().bindings[opened.local];
      if (!workspace.sessionIds.includes(binding.hostSessionId))
        await workspace.attachSession(binding.hostSessionId);
      current();
      return binding;
    } finally {
      version.delete(id);
    }
  };
}

/** @typedef {import('../../generated/network/SubmitRequest.js').SubmitRequest} SubmitRequest */
/** @param {{ledger: import('../host/ledger.js').Ledger, client:ReturnType<typeof import('./client.js').createMailboxClient>, bootId:string, current:()=>void}} options */
export function createContactRoutes({ ledger, client, bootId, current }) {
  const locks = createKeyedMutex();
  return {
    /** @param {SubmitRequest} request @param {string} bindingId @param {boolean} newConversation @param {AbortSignal|undefined} signal @param {(request:SubmitRequest)=>Promise<any>} send */
    resolve(request, bindingId, newConversation, signal, send) {
      return locks.run(bindingId + '/' + request.to.node, async () => {
        current();
        signal?.throwIfAborted();
        const previous = newConversation
          ? undefined
          : Object.values(ledger.peek().durable?.submissions ?? {}).reverse().find(
              (saved) =>
                saved.bindingId === bindingId &&
                !saved.failure &&
                saved.request.kind === 'first_contact' &&
                saved.request.to.node === request.to.node &&
                saved.request.to.realm === request.to.realm,
            );
        /** @type {SubmitRequest} */
        const contact = previous?.request ?? {
          ...request,
          body: { subtype: 'text', text: '' },
          ttl: 120,
        };
        const submitted = previous?.result
          ? parseStrictJson(Buffer.from(previous.result))
          : await send(contact);
        if (submitted.status !== 'contact_pending')
          throw new Error('invalid contact submission');
        for (let attempt = 0; attempt < 12; attempt++) {
          const reply = await client.request(
            client.frame('contact_route', {
              boot_id: bootId,
              contact_id: submitted.message_id,
              source_binding: contact.source.source_binding,
            }),
            'contact_route_result',
            signal,
          );
          current();
          signal?.throwIfAborted();
          if (
            reply.contact_id !== submitted.message_id ||
            reply.thread_id !== submitted.thread_id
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
        throw Object.assign(new Error('network.contact_pending'), {
          code: 'network.contact_pending',
        });
      });
    },
  };
}
