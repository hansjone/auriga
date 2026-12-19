import { partition } from './host/partitions.js';
import { createBrokerNetworkPort } from './broker-port.js';
import { networkInstallation } from './installation.js';
import { parseStrictJson } from './trust/jcs.js';

/** The shell opens one network connection for the current client identity.
 * @param {{broker:any,contexts:any,desktop?:boolean,migratePreferences?:(owner:string)=>Promise<void>,issuer:string,origin:string,installation?:any,loadInstallation?:(scope:any,installation:import('./runtime-types.js').NetworkInstallation)=>Promise<any>}} options */
export function createBrokerNetworkProvider({
  broker,
  contexts,
  desktop = false,
  migratePreferences,
  issuer,
  origin,
  installation: input,
  loadInstallation,
}) {
  const fixedInstallation = input ? networkInstallation(input) : undefined;
  const bridge = createBrokerNetworkPort({ broker, contexts });
  return {
    kind: /** @type {const} */ ('device-connection'),
    setPaused: bridge.setPaused,
    async prepare(/** @type {{signal:AbortSignal}} */ { signal }) {
      const check = broker.state.fence();
      const snapshot = broker.state.current();
      const identity = snapshot.identity;
      let installation = fixedInstallation;
      if (!installation) {
        const { body } = await broker.call('network_configuration', {});
        check();
        signal.throwIfAborted();
        if (
          body.schemaVersion !== 1 ||
          body.platformOrigin !== origin ||
          body.tenant !== identity.tenantId ||
          body.device !== identity.deviceId
        )
          throw new Error('network configuration identity mismatch');
        installation = networkInstallation(body.network);
      }
      const installed = await loadInstallation?.(
        {
          tenant_id: identity.tenantId,
          target_id: identity.deviceId,
          realm: installation.realm,
        },
        installation,
      );
      check();
      signal.throwIfAborted();
      /** @type {any} */ let port;
      const receivers = new Set();
      const open = async () => {
        check();
        signal.throwIfAborted();
        if (!port)
          port = await bridge.open((bytes) => {
            for (const receive of receivers) receive(bytes);
          });
        check();
        signal.throwIfAborted();
        return port;
      };
      signal.addEventListener(
        'abort',
        () => {
          void port?.close();
        },
        { once: true },
      );
      const read = async (/** @type {string} */ operation) => {
        let result;
        switch (operation) {
          case 'getPublicNetworkControl':
            result = await broker.call('getPublicNetworkControl', {});
            break;
          case 'getNetworkKeys':
            result = await broker.call('getNetworkKeys', {});
            break;
          case 'getNetworkKeyAnnouncement':
            result = await broker.call('getNetworkKeyAnnouncement', {});
            break;
          default:
            throw new Error('unknown fixed network control operation');
        }
        check();
        signal.throwIfAborted();
        const wire = result.body.wire;
        const bytes =
          typeof wire === 'string'
            ? Buffer.from(wire, 'base64')
            : Buffer.alloc(0);
        if (
          !bytes.length ||
          bytes.length > 33554432 ||
          bytes.toString('base64') !== wire
        )
          throw new Error('invalid signed network wire');
        return parseStrictJson(bytes);
      };
      return {
        kind: /** @type {const} */ ('device-connection'),
        async migratePreferences(/** @type {string} */ owner) {
          check();
          await migratePreferences?.(owner);
          check();
        },
        storageKey: partition(issuer, identity.tenantId, identity.deviceId),
        ledgerScope: desktop
          ? partition(issuer, identity.tenantId, identity.memberId)
          : undefined,
        url: installation.wssUrl,
        origin,
        roots: installation.roots,
        ...installed,
        async listSystems(/** @type {string|undefined} */ cursor) {
          check();
          const result = await broker.call('listNetworkSystems', {
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          check();
          return result.body;
        },
        async register() {
          const registration = (await open()).takeRegistration();
          if (registration.realm !== installation.realm)
            throw new Error('network registration installation mismatch');
          return registration;
        },
        async refresh(/** @type {any} */ trust) {
          await trust.installControl(await read('getPublicNetworkControl'));
          await trust.update(await read('getNetworkKeys'));
          await trust.announce(await read('getNetworkKeyAnnouncement'));
          check();
          trust.assertUsable();
        },
        async confirmControlReceipt(/** @type {any} */ receipt) {
          await broker.call('confirmNetworkControl', {
            receiptWire: Buffer.from(JSON.stringify(receipt)).toString(
              'base64',
            ),
          });
          check();
        },
        async getTicket() {
          throw new Error('network tickets are owned by the shell');
        },
        async submit(
          /** @type {any} */ request,
          /** @type {AbortSignal} */ active,
          /** @type {string|undefined} */ hostSessionId,
        ) {
          if (!hostSessionId)
            throw new Error('network source session unavailable');
          active.throwIfAborted();
          const result = await bridge.submit(
            hostSessionId,
            Buffer.from(JSON.stringify(request)),
            active,
          );
          active.throwIfAborted();
          check();
          return Buffer.from(result.resultWire, 'base64');
        },
        transportFactory(/** @type {any} */ options) {
          let state = 'idle';
          const epoch = 1;
          let off = () => {};
          const receive = (/** @type {Buffer} */ bytes) =>
            options.onMessage(bytes, epoch);
          return {
            get state() {
              return state;
            },
            get epoch() {
              return epoch;
            },
            async start() {
              const current = await open();
              receivers.add(receive);
              off = current.onClosed(() => {
                state = 'stopped';
                options.onState({ state, epoch });
              });
              state = 'ready';
              options.onState({ state, epoch });
              return current;
            },
            async send(
              /** @type {Uint8Array} */ bytes,
              /** @type {string|undefined} */ hostSessionId,
            ) {
              if (state !== 'ready')
                throw new Error('network transport stopped');
              check();
              await (await open()).send(bytes, hostSessionId);
            },
            async stop() {
              state = 'stopped';
              off();
              receivers.delete(receive);
              const closing = port;
              port = undefined;
              await closing?.close();
            },
          };
        },
      };
    },
    close() {
      bridge.close();
    },
  };
}
