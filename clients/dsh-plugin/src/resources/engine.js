import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { mkdir, readFile, open, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createFileLedgerStore } from '../network/host/store.js';
import { openResourceGate } from './gate.js';
import { createMemberApi, installation, memberIdentity } from './member-api.js';
import { validateArchive } from './archive.js';
import { canonicalize } from './json.js';
import {
  readResourceRoots,
  verifyRevocations,
  isRevoked,
  uuid,
  refuse,
  exact,
} from './trust.js';
const BOOT = `${process.pid}:${performance.timeOrigin}`;
/** @typedef {ReturnType<import('./host.js').resourceHost>} Host */
/** @param {{directory:string,runtime?:any,host:Host,trustFile?:string,roots?:()=>Promise<{releaseKeys:ReadonlyMap<string,import('node:crypto').KeyObject>,revocationKeys:ReadonlyMap<string,import('node:crypto').KeyObject>}>,fetchImpl?:typeof fetch,alive?:()=>boolean,now?:()=>number,identity?:{tenantId:string,ownerId:string,clientId:string},current?:()=>any,identityReady?:()=>boolean}} options */
export async function openMemberResources(options) {
  const { host, directory, now = Date.now } = options;
  const identity = options.identity ?? memberIdentity(options.runtime);
  function activeApi() {
    const runtime = options.current ? options.current() : options.runtime;
    const client = createMemberApi({
      ...options,
      runtime,
      alive: () =>
        (!options.alive || options.alive()) &&
        (!options.current || options.current() === runtime),
    });
    if (
      client.identity.tenantId !== identity.tenantId ||
      client.identity.ownerId !== identity.ownerId ||
      client.identity.clientId !== identity.clientId
    )
      refuse('common.unauthenticated');
    return client;
  }
  const root = join(
    directory,
    identity.tenantId,
    identity.ownerId,
    identity.clientId,
  );
  const store = await createFileLedgerStore({
    dir: join(root, 'manifest'),
  }).open();
  /** @type {Awaited<ReturnType<typeof openResourceGate>>} */
  let gate;
  try {
    gate = await openResourceGate(
      await createFileLedgerStore({ dir: join(root, 'release') }).open(),
    );
  } catch (error) {
    await store.close();
    throw error;
  }
  /** @type {{schemaVersion:number, records:Record<string,any>, operations:Record<string,any>, revocation?:any}} */
  let state = {
    schemaVersion: 1,
    records: Object.create(null),
    operations: Object.create(null),
  };
  try {
    const loaded = /** @type {any} */ (await store.load());
    if (loaded !== undefined) {
      if (
        loaded.schemaVersion !== 1 ||
        !loaded.records ||
        !loaded.operations ||
        Array.isArray(loaded.records) ||
        Array.isArray(loaded.operations)
      )
        refuse('resource.storage_unavailable');
      for (const [id, value] of Object.entries(loaded.records)) {
        const r = /** @type {any} */ (value);
        if (
          !uuid(id) ||
          r.row?.packageId !== id ||
          typeof r.name !== 'string' ||
          !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(r.name)
        )
          refuse('resource.storage_unavailable');
        installation(r.row, identity.clientId);
        // Older manifests predate preservation of the original envelope bytes.
        if (r.envelope && !r.envelopeWire)
          r.envelopeWire = Buffer.from(JSON.stringify(r.envelope)).toString(
            'base64',
          );
      }
      for (const [key, value] of Object.entries(loaded.operations)) {
        const op = /** @type {any} */ (value);
        const input = op?.input;
        if (
          !exact(input, ['packageId', 'versionId', 'action', 'key']) ||
          !uuid(input.packageId) ||
          !uuid(input.versionId) ||
          !['install', 'enable', 'disable', 'remove'].includes(input.action) ||
          input.key !== key ||
          !/^[A-Za-z0-9_-]{1,64}$/.test(key) ||
          op.fingerprint !== canonicalize(input)
        )
          refuse('resource.storage_unavailable');
        if (op.row) installation(op.row, identity.clientId);
      }
      loaded.records = Object.assign(Object.create(null), loaded.records);
      loaded.operations = Object.assign(Object.create(null), loaded.operations);
      state = loaded;
    }
  } catch (error) {
    await store.close();
    await gate.close();
    throw error;
  }
  const roots = options.roots ?? (() => readResourceRoots(options.trustFile));
  let closed = false,
    poisoned = false;
  let tail = Promise.resolve();
  let commits = Promise.resolve();
  async function save() {
    try {
      const commit = commits.then(() => store.commit(state));
      commits = commit.catch(() => {});
      await commit;
    } catch {
      poisoned = true;
      refuse('resource.storage_unavailable');
    }
  }
  /** @template T @param {()=>Promise<T>} work */
  function serial(work) {
    const result = tail.then(async () => {
      if (closed || poisoned) refuse('resource.storage_unavailable');
      return work();
    });
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  /** @param {any} list @param {Awaited<ReturnType<typeof roots>>} trusted */
  async function revocations(list, trusted) {
    state.revocation = verifyRevocations(
      list,
      identity.tenantId,
      trusted.revocationKeys,
      now(),
      state.revocation,
    );
    await save();
    return state.revocation.list;
  }
  /** @param {any} ref @param {any} download */
  async function verifyDownload(ref, download) {
    const trusted = await roots(),
      list = await revocations(download.revocations, trusted),
      envelope = download.envelope;
    if (
      isRevoked(list, envelope) ||
      ![
        'any',
        process.platform === 'win32'
          ? 'windows'
          : process.platform === 'linux'
            ? 'linux'
            : 'unsupported',
      ].includes(envelope.statement.os) ||
      ![
        'any',
        process.arch === 'arm64'
          ? 'arm64'
          : process.arch === 'x64'
            ? 'amd64'
            : 'unsupported',
      ].includes(envelope.statement.arch)
    )
      refuse();
    const verifiedAt = now();
    await gate.check(download.wire, download.archive, {
      expected: {
        tenantId: identity.tenantId,
        packageId: ref.pack.id,
        versionId: ref.version.id,
        releaseSequence: ref.version.releaseSequence,
        statement: {
          ...envelope.statement,
          purpose: 'plugin',
          name: ref.pack.name,
          version: ref.version.version,
          digest: ref.version.digest,
        },
        sizeBytes: ref.version.sizeBytes,
      },
      releaseKeys: trusted.releaseKeys,
      now: verifiedAt,
    });
    await validateArchive(download.archive, {
      name: ref.pack.name,
      version: ref.version.version,
    });
    const folder = join(root, 'archives');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if ((await lstat(folder)).isSymbolicLink())
      refuse('resource.storage_unavailable');
    const file = join(folder, ref.version.digest.slice(7) + '.tgz');
    let handle;
    try {
      handle = await open(file, 'wx', 0o400);
      await handle.writeFile(download.archive);
      await handle.sync();
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'EEXIST') throw error;
      if (
        (await lstat(file)).isSymbolicLink() ||
        'sha256:' +
          createHash('sha256')
            .update(await readFile(file))
            .digest('hex') !==
          ref.version.digest
      )
        refuse('resource.storage_unavailable');
    } finally {
      await handle?.close();
    }
    return {
      file,
      admit: () =>
        gate.admit(download.wire, download.archive, {
          expected: { ...envelope, sizeBytes: ref.version.sizeBytes },
          releaseKeys: trusted.releaseKeys,
          now: verifiedAt,
        }),
    };
  }
  /** @param {any} pack @param {string} action */
  function policy(pack, action) {
    if (
      !['l1', 'l2', 'l3', 'l4'].includes(pack.level) ||
      (pack.level === 'l1' && ['disable', 'remove'].includes(action)) ||
      (pack.level === 'l2' && action === 'remove') ||
      (pack.level === 'l4' &&
        (pack.ownerId !== identity.ownerId || pack.visibility !== 'private'))
    )
      refuse('resource.level_locked');
  }
  /** @param {any} record */
  async function report(record) {
    const source = record.row;
    record.reportKey ??= randomUUID();
    await save();
    const observed = await activeApi().report(
      source,
      record.reportState,
      record.reportKey,
    );
    record.row = observed;
    record.reportState = undefined;
    record.reportKey = undefined;
    const op = state.operations[record.operation];
    if (op) {
      op.complete = true;
      op.result = projection(record);
    }
    await save();
  }
  /** @param {any} op */
  async function perform(op) {
    activeApi().check();
    if (op.restartRequired && op.boot === BOOT) return;
    const { packageId, versionId, action, key } = op.input;
    const ref = await activeApi().reference(packageId, versionId);
    policy(ref.pack, action);
    let file, admit, verifiedEnvelope, verifiedWire;
    if (['install', 'enable'].includes(action)) {
      if (!ref.pack.enabled || ref.version.state !== 'published')
        refuse('resource.state_conflict');
      // Ticket issuance/consumption never retries automatically. A new attempt
      // receives fresh keys even when a selection intent is being recovered.
      const download = await activeApi().download(ref);
      ({ file, admit } = await verifyDownload(ref, download));
      verifiedEnvelope = download.envelope;
      verifiedWire = download.wire;
    }
    if (!op.row) {
      const rows = await activeApi().list(),
        selected = rows.find((r) => r.packageId === packageId);
      op.ifMatch ??= selected?.revision ?? 0;
      await save();
      op.row = await activeApi().select(
        ref,
        action,
        op.ifMatch,
        'select-' + key,
      );
      await save();
    }
    installation(op.row, identity.clientId);
    const latest = (await activeApi().list()).find(
      (r) => r.packageId === packageId,
    );
    if (
      !latest ||
      latest.revision !== op.row.revision ||
      latest.versionId !== versionId ||
      latest.digest !== ref.version.digest
    )
      refuse('common.conflict');
    if (op.row.versionId !== versionId || op.row.digest !== ref.version.digest)
      refuse('common.conflict');
    const previous = state.records[packageId];
    const record = (state.records[packageId] = {
      ...previous,
      row: op.row,
      name: ref.pack.name,
      version: ref.version.version,
      operation: key,
      restartRequired: false,
    });
    if (verifiedEnvelope) record.pendingEnvelope = verifiedEnvelope;
    await save();
    try {
      activeApi().check();
      let actual = await host.observe(record.name);
      /** @param {{restartRequired:boolean}} outcome */
      async function changed(outcome) {
        if (!outcome.restartRequired) return false;
        op.restartRequired = true;
        op.boot = BOOT;
        record.restartRequired = true;
        record.activationPending = false;
        await save();
        return true;
      }
      if (action !== 'install') refuse('common.forbidden');
      if (actual?.state === 'unknown' || actual?.installed)
        refuse('resource.state_conflict');
      if (!file || !admit) refuse('resource.apply_failed');
      const outcome = await host.install(file, record.name);
      await admit();
      if (await changed(outcome)) return;
      actual = await host.observe(record.name);
      record.localVersion = actual?.installed ? actual.version : null;
      record.localEnabled = actual?.installed && actual.enabled === true;
      record.localDigest = actual?.installed ? ref.version.digest : null;
      record.envelope = verifiedEnvelope;
      record.envelopeWire =
        verifiedWire && Buffer.from(verifiedWire).toString('base64');
      record.activationPending = false;
      op.restartRequired = false;
      record.restartRequired = false;
      record.reportState =
        actual?.installed === true &&
        actual.enabled === true &&
        actual.active === true &&
        actual.version === ref.version.version
          ? 'applied'
          : undefined;
      record.pluginObservation = actual ?? { state: 'unknown' };
      await save();
    } catch (error) {
      record.activationPending = false;
      record.reportState = 'failed';
      await save();
      try {
        await report(record);
      } catch {
        /* Durable pending report is retried on a later sync. */
      }
      throw error;
    }
    if (record.reportState) await report(record);
    op.complete = true;
    op.row = record.row;
    op.result = projection(record);
    await save();
  }
  /** Never expose tickets, tokens, root keys, archive paths or manager diagnostics.
   * @param {any} r */
  function projection(r) {
    return {
      ...r.row,
      name: r.name,
      version: r.version,
      localVersion: r.localVersion ?? null,
      localEnabled: r.localEnabled === true,
      restartRequired: r.restartRequired === true,
      syncPending: !!r.reportState,
      pluginObservation: r.pluginObservation ?? { state: 'unknown' },
      renewalState: r.renewalState ?? 'current',
    };
  }
  /** @param {any} r */
  async function observedProjection(r) {
    /** @type {any} */ const value = projection(r);
    try {
      const actual = await host.observe(r.name);
      value.pluginObservation = actual ?? { state: 'unknown' };
      if (actual?.installed === true) {
        value.localVersion = actual.version;
        value.localEnabled = actual.enabled;
      } else if (actual?.installed === false) {
        value.localVersion = null;
        value.localEnabled = false;
      } else {
        value.localVersion = null;
        value.localEnabled = null;
      }
    } catch {
      value.pluginObservation = { state: 'unknown' };
      value.localVersion = null;
      value.localEnabled = null;
    }
    return value;
  }
  async function sync() {
    const remote = await activeApi().list();
    const items = [];
    for (const row of remote) {
      const record = state.records[row.packageId];
      if (record) {
        const value = await observedProjection(record);
        if (row.revision > value.revision) {
          Object.assign(value, row);
          try {
            const ref = await activeApi().reference(
              row.packageId,
              row.versionId,
            );
            value.version = ref.version.version;
          } catch {
            value.version = row.versionId;
          }
        }
        items.push(value);
      } else {
        let name = row.packageId,
          version = row.versionId;
        try {
          const ref = await activeApi().reference(row.packageId, row.versionId);
          name = ref.pack.name;
          version = ref.version.version;
        } catch {
          /* Do not infer local bytes from a remote member report. */
        }
        items.push({
          ...row,
          name,
          version,
          localVersion: null,
          localEnabled: null,
          pluginObservation: { state: 'unknown' },
          restartRequired: false,
          syncPending: false,
        });
      }
    }
    for (const [id, record] of Object.entries(state.records))
      if (!remote.some((r) => r.packageId === id))
        items.push(await observedProjection(record));
    return { identity, items, reportSource: 'member', offline: false };
  }
  async function authenticatedSync() {
    try {
      activeApi().check();
    } catch (error) {
      if (/** @type {any} */ (error).code === 'common.unauthenticated') return;
      throw error;
    }
    return sync();
  }
  let watching = false,
    refreshed = 0;
  const timer = setInterval(() => {
    if (watching) return;
    watching = true;
    void serial(async () => {
      const refresh = now() - refreshed >= 30000;
      if (refresh) {
        refreshed = now();
        await authenticatedSync();
      }
    })
      .catch(() => {})
      .finally(() => {
        watching = false;
      });
  }, 1000);
  timer?.unref();
  return {
    identity,
    list: () =>
      serial(async () => {
        activeApi().check();
        try {
          return await sync();
        } catch (error) {
          if (
            [
              'common.unauthenticated',
              'common.forbidden',
              'common.not_found',
            ].includes(/** @type {any} */ (error).code) ||
            !Object.keys(state.records).length
          )
            throw error;
          return {
            identity,
            items: await Promise.all(
              Object.values(state.records).map(observedProjection),
            ),
            reportSource: 'member',
            offline: true,
          };
        }
      }),
    /** @param {{packageId:string,versionId:string,action:string,key:string}} input */
    apply(input) {
      return serial(async () => {
        if (
          !exact(input, ['packageId', 'versionId', 'action', 'key']) ||
          !uuid(input.packageId) ||
          !uuid(input.versionId) ||
          input.action !== 'install' ||
          !/^[A-Za-z0-9_-]{1,64}$/.test(input.key)
        )
          refuse('common.validation_failed');
        const fingerprint = canonicalize(input);
        let op = state.operations[input.key];
        if (op && op.fingerprint !== fingerprint) refuse('common.conflict');
        if (!op) {
          for (const [key, receipt] of Object.entries(state.operations))
            if (receipt.complete && receipt.createdAt < now() - 86400000)
              delete state.operations[key];
          if (Object.keys(state.operations).length >= 4096)
            refuse('common.rate_limited');
          op = state.operations[input.key] = {
            input: { ...input },
            fingerprint,
            createdAt: now(),
          };
          await save();
        }
        if (op.complete) {
          const recorded = state.records[input.packageId];
          return recorded ? observedProjection(recorded) : op.result;
        }
        await perform(op);
        const record = state.records[input.packageId];
        if (!record) refuse('resource.apply_failed');
        return projection(record);
      });
    },
    monitor: () => serial(authenticatedSync),
    enforce: () => serial(authenticatedSync),
    cachedRevocations: () => state.revocation?.list,
    /** @param {any} list */
    acceptRevocations(list) {
      return serial(async () => {
        const checked = verifyRevocations(
          list,
          identity.tenantId,
          (await roots()).revocationKeys,
          now(),
          state.revocation,
          true,
        );
        if (!state.revocation || checked.revision > state.revocation.revision) {
          state.revocation = checked;
          await save();
        }
      });
    },
    async close() {
      closed = true;
      clearInterval(timer);

      await tail;
      await commits;
      await gate.close();
      await store.close();
    },
  };
}
