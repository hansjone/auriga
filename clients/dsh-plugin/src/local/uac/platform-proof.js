import { performance } from 'node:perf_hooks';
import { createConnectionDiagnostics } from '../diagnostic-events.js';
import { localFailureDiagnostic } from '../diagnostic.js';

const fault = (/** @type {string} */ code) =>
  Object.assign(new Error(code), { code });
const same = (/** @type {any} */ a, /** @type {any} */ b) =>
  a?.generation === b?.generation &&
  a?.empNo === b?.empNo &&
  a?.token === b?.token &&
  a?.qrLoginSequence === b?.qrLoginSequence;

/** Relay only from the local backend to its OS-authenticated shell peer.
 * Credentials stay in memory and never pass through page status/commands.
 * @param {{identity:any,broker:any,setTimer?:typeof setInterval,clearTimer?:typeof clearInterval,monotonic?:()=>number,diagnostics?:ReturnType<typeof createConnectionDiagnostics>}} options */
export function bindLocalUacProof({
  identity,
  broker,
  setTimer = setInterval,
  clearTimer = clearInterval,
  monotonic = () => performance.now(),
  diagnostics = createConnectionDiagnostics({ monotonic }),
}) {
  if (!identity?.proofCredentials || !identity?.subscribe)
    return Object.assign(() => {}, {
      async flush() {
        throw fault('common.unavailable');
      },
    });
  let closed = false;
  const proofTick = 10_000;
  const renewAfter = 15_000;
  /** @type {{credential:{generation:string,empNo:string,token:string,qrLoginSequence?:number}|null,sentAt:number}|undefined} */ let delivered;
  /** @type {{credential:any, dispatched:boolean, work:Promise<void>}|undefined} */ let active;
  let lastFailure = '',
    lastWarningAt = -Infinity,
    failureStreak = 0;
  /** @param {string} stage @param {unknown} error */
  function warn(stage, error) {
    const { category, code, status } = localFailureDiagnostic(error);
    const signature = JSON.stringify([stage, category, code, status]);
    const time = monotonic();
    if (signature === lastFailure) {
      failureStreak++;
      const windowMs = failureStreak > 3 ? 300000 : 60000;
      if (time - lastWarningAt < windowMs) return;
    } else {
      failureStreak = 1;
    }
    lastFailure = signature;
    lastWarningAt = time;
    diagnostics.record('WARN', 'uac', stage, {
      reason: category,
      code,
      status,
    });
  }
  function deliver(newPeer = false) {
    if (closed) return Promise.reject(fault('common.conflict'));
    const credential = identity.proofCredentials();
    const stage = !credential
      ? 'proof_clear'
      : delivered && same(delivered.credential, credential) && !newPeer
        ? 'proof_renew'
        : 'proof_deliver';
    if (
      active &&
      same(active.credential, credential) &&
      !(newPeer && active.dispatched)
    )
      return active.work;
    const job = { credential, dispatched: false, work: Promise.resolve() };
    active = job;
    const check = () => {
      if (
        closed ||
        active !== job ||
        !same(credential, identity.proofCredentials())
      )
        throw fault('common.conflict');
    };
    job.work = (async () => {
      try {
        if (credential && broker.state && !broker.state.ipcReady()) {
          // Discover the shell peer without issuing any platform login command.
          await broker.state.recoverConnection(credential.qrLoginSequence);
          check();
          if (!broker.state.ipcReady()) throw fault('common.unavailable');
        }
        job.dispatched = true;
        const sentAt = monotonic();
        await broker.localUac(credential, check);
        check();
        if (credential && broker.state && !broker.state.ipcReady())
          throw fault('common.unavailable');
        delivered = {
          credential: credential ? { ...credential } : null,
          sentAt,
        };
        lastFailure = '';
        failureStreak = 0;
        lastWarningAt = -Infinity;
      } catch (error) {
        check(); // Don't leak transport or validation error details.
        warn(stage, error);
        throw fault('common.unavailable');
      } finally {
        if (active === job) active = undefined;
      }
    })();
    return job.work;
  }
  const publish = () => {
    if (!closed) void deliver().catch(() => {});
  };
  const off = identity.subscribe(publish);
  // A new peer has no lease, even if its shell epoch did not change.
  const offReady = broker.state?.subscribeReady?.(() => {
    delivered = undefined;
    failureStreak = 0;
    lastWarningAt = -Infinity;
    if (!closed) void deliver(true).catch(() => {});
  });
  const offTransition = broker.state?.subscribeTransition?.(
    (/** @type {string} */ state, /** @type {string|undefined} */ previous) => {
      if (
        previous === 'authenticated' &&
        state !== 'authenticated' &&
        broker.state.ipcReady() &&
        identity.proofCredentials()
      )
        publish();
    },
  );
  const timer = setTimer(() => {
    if (
      delivered &&
      same(delivered.credential, identity.proofCredentials()) &&
      broker.state?.ipcReady() &&
      broker.state.current()?.state === 'authenticated' &&
      // Allow jitter on the first tick and renew before the peer's 30s lease expires.
      (!delivered.credential || monotonic() - delivered.sentAt < renewAfter)
    )
      return;
    publish();
  }, proofTick);
  timer.unref?.();
  publish();
  return Object.assign(
    () => {
      if (closed) return;
      closed = true;
      active = undefined;
      delivered = undefined;
      clearTimer(timer);
      off();
      offReady?.();
      offTransition?.();
      void broker.localUac(null).catch((/** @type {unknown} */ error) => {
        const { code, category } = localFailureDiagnostic(error);
        if (
          category !== 'cancelled' &&
          code !== 'common.unavailable' &&
          code !== 'common.conflict'
        )
          warn('proof_clear', error);
      });
    },
    {
      async flush() {
        const expected = identity.proofCredentials();
        if (!expected) throw fault('common.unauthenticated');
        await deliver();
        if (closed || !same(expected, identity.proofCredentials()))
          throw fault('common.conflict');
      },
    },
  );
}
