import { parseStrictJson } from './trust/jcs.js';

// Only the local broker boundary can attest that IPC has never been entered.
export class BeforeNetworkDispatch extends Error {
  code = 'common.unavailable';
  retryable = true;
  constructor() {
    super('common.unavailable');
  }
}

/** Secret-free network transport. The shell owns the node connection;
 * source observations and submissions are bound to their native conversation.
 * This port does not invent first-install or durable READY authority.
 * @param {{broker:any,contexts:any}} options */
export function createBrokerNetworkPort({ broker, contexts }) {
  /** @type {any} */ let connection;
  /** @type {Promise<any>|undefined} */ let opening;
  const unsubscribe = broker.state.subscribeInvalidation(() => {
    void connection?.close();
  });
  let closed = false;
  let paused = false;
  /** @type {Set<{confirmed:boolean}>} */
  const unconfirmed = new Set();
  /** @type {Set<Promise<void>>} */
  const cancelling = new Set();
  // Normal disposal stays best effort. A cloud pause, however, cannot
  // acknowledge a stream whose cancellation has not been confirmed.
  async function cancel(
    /** @type {string} */ streamId,
    stop = { confirmed: false },
  ) {
    const operation = (async () => {
      try {
        await broker.streamCommand({ streamId, action: 'cancel' });
      } catch {
        if (!stop.confirmed) unconfirmed.add(stop);
      }
    })();
    cancelling.add(operation);
    await operation;
    cancelling.delete(operation);
  }
  const fail = () => {
    throw Object.assign(new Error('network.unauthorized'), {
      code: 'network.unauthorized',
    });
  };
  async function open(/** @type {(bytes:Buffer)=>void} */ receive) {
    if (closed || paused) return fail();
    const check = broker.state.fence();
    if (connection) {
      connection.listen(receive);
      return connection;
    }
    const pending = (opening ??= establish(check, receive));
    try {
      const port = await pending;
      check();
      port.listen(receive);
      return port;
    } finally {
      if (opening === pending) opening = undefined;
    }
  }
  async function establish(
    /** @type {()=>void} */ check,
    /** @type {(bytes:Buffer)=>void} */ firstReceiver,
  ) {
    const snapshot = broker.state.current();
    const result = await broker.call('network_open', {});
    const streamId = result.body.streamId;
    let registration = result.body.registration;
    try {
      check();
      const binding = result.body.binding;
      if (
        binding?.shellEpoch !== snapshot?.shellEpoch ||
        binding?.revision !== snapshot?.revision ||
        registration?.tenant !== snapshot?.identity?.tenantId ||
        registration?.device !== snapshot?.identity?.deviceId ||
        !/^[1-9][0-9]*$/.test(registration?.realm ?? '') ||
        !/^[1-9][0-9]*$/.test(registration?.node ?? '') ||
        BigInt(registration.realm) > 18446744073709551615n ||
        BigInt(registration.node) > 18446744073709551615n ||
        registration.systemAddress !==
          `aur1:${BigInt(registration.realm).toString(16)}.${BigInt(registration.node).toString(16)}.0`
      )
        return fail();
      if (closed || paused) return fail();
    } catch (error) {
      await cancel(streamId);
      throw error;
    }
    /** @type {Set<(bytes:Buffer)=>void>} */ const receivers = new Set([
      firstReceiver,
    ]);
    /** @type {Set<()=>void>} */ const closedListeners = new Set();
    const stop = { confirmed: false };
    let retired = false,
      sequence = 0;
    let pendingCredit = 0;
    let grantingCredit = false;
    const current = () => {
      check();
      if (closed || paused || retired || connection !== port) return fail();
    };
    const port = {
      takeRegistration() {
        current();
        const result = { ...registration };
        registration = { ...registration, created: false };
        return result;
      },
      onClosed(/** @type {()=>void} */ listener) {
        current();
        closedListeners.add(listener);
        return () => closedListeners.delete(listener);
      },
      listen(/** @type {(bytes:Buffer)=>void} */ receive) {
        current();
        receivers.add(receive);
      },
      async send(
        /** @type {Uint8Array} */ bytes,
        /** @type {string|undefined} */ hostSessionId,
      ) {
        current();
        if (bytes.byteLength > 65536) return fail();
        parseStrictJson(Buffer.from(bytes));
        const source = hostSessionId && (await contexts.session(hostSessionId));
        function checkSource() {
          if (
            source &&
            !contexts.validSession(hostSessionId, source.executionContextId)
          )
            return fail();
        }
        current();
        checkSource();
        const result = await broker.call('network_send', {
          streamId,
          frameWire: Buffer.from(bytes).toString('base64'),
          ...(source ? { executionContextId: source.executionContextId } : {}),
        });
        current();
        checkSource();
        return result.body;
      },
      async close() {
        if (retired) return;
        retired = true;
        registration = undefined;
        receivers.clear();
        for (const listener of closedListeners) {
          try {
            listener();
          } catch {
            // One consumer cannot retain the retired shell stream.
          }
        }
        closedListeners.clear();
        if (connection === port) connection = undefined;
        if (!stop.confirmed) await cancel(streamId, stop);
      },
    };
    connection = port;
    /** @param {number} bytes */
    function credit(bytes) {
      pendingCredit += bytes;
      if (grantingCredit || retired) return;
      grantingCredit = true;
      // The broker settles a credit command with the next event. A burst can
      // spend several grants' worth of existing credit before its reply arrives.
      void (async () => {
        try {
          while (!retired && pendingCredit) {
            const creditBytes = Math.min(pendingCredit, 65536);
            pendingCredit -= creditBytes;
            await broker.streamCommand({
              streamId,
              action: 'credit',
              creditBytes,
            });
          }
        } catch {
          await port.close();
        } finally {
          grantingCredit = false;
        }
      })();
    }
    try {
      await broker.subscribeStream(streamId, (/** @type {any} */ event) => {
        // The local broker validates the event and its subscription binding.
        // Streams.end retires the link before delivering a terminal event and
        // can discard queued frames. Never cancel that dead stream again.
        // A delayed notification only settles its own racing cancellation.
        if (
          event &&
          event.streamId === streamId &&
          event.shellEpoch === snapshot.shellEpoch &&
          event.revision === snapshot.revision &&
          Number.isSafeInteger(event.sequence) &&
          event.sequence >= sequence &&
          ['end', 'closed', 'error'].includes(event.type)
        ) {
          stop.confirmed = true;
          unconfirmed.delete(stop);
          void port.close();
          return;
        }
        try {
          current();
          if (!event || event.sequence !== sequence++ || event.type !== 'data')
            throw new Error('network unavailable');
          const bytes = Buffer.from(event.data, 'base64');
          if (bytes.length > 65536 || bytes.toString('base64') !== event.data)
            return fail();
          parseStrictJson(bytes);
          for (const receive of receivers) receive(bytes);
          current();
          credit(bytes.length);
        } catch {
          void port.close();
        }
      });
      // Credit replies carry the next downstream event. Waiting here would
      // prevent the caller from sending the READY that produces that event.
      credit(65536);
      current();
      return port;
    } catch (error) {
      await port.close();
      throw error;
    }
  }
  return {
    open,
    async setPaused(/** @type {boolean} */ value) {
      paused = value;
      if (!value) return;
      // A stream may be in network_open, subscribing, already connected,
      // or retiring after its signal was aborted. Fence all four cases.
      await Promise.all([opening?.catch(() => {}), connection?.close()]);
      await Promise.all(cancelling);
      if (unconfirmed.size) throw new Error('Network stop unconfirmed');
    },
    async submit(
      /** @type {string} */ hostSessionId,
      /** @type {Uint8Array} */ request,
      /** @type {AbortSignal|undefined} */ signal = undefined,
    ) {
      signal?.throwIfAborted();
      if (closed || paused || request.byteLength > 65536) return fail();
      parseStrictJson(Buffer.from(request));
      let dispatched = false;
      try {
        const check = broker.state.fence(),
          context = await contexts.session(hostSessionId);
        const current = () => {
          signal?.throwIfAborted();
          check();
          if (
            closed ||
            paused ||
            !contexts.validSession(hostSessionId, context.executionContextId)
          )
            fail();
        };
        current();
        const result = await broker.call(
          'network_submit',
          {
            executionContextId: context.executionContextId,
            requestWire: Buffer.from(request).toString('base64'),
          },
          {
            onDispatch: () => {
              current();
              dispatched = true;
            },
          },
        );
        current();
        return result.body;
      } catch (error) {
        signal?.throwIfAborted();
        if (
          !dispatched &&
          /** @type {{code?:string}|null} */ (error)?.code ===
            'common.unavailable'
        )
          throw new BeforeNetworkDispatch();
        throw error;
      }
    },
    close() {
      closed = true;
      unsubscribe();
      void connection?.close();
    },
  };
}
