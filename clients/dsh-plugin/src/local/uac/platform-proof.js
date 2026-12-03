const fault = (/** @type {string} */ code) =>
  Object.assign(new Error(code), { code });
const same = (/** @type {any} */ a, /** @type {any} */ b) =>
  a?.generation === b?.generation &&
  a?.empNo === b?.empNo &&
  a?.token === b?.token;

/** Relay only from the local backend to its OS-authenticated shell peer.
 * Credentials stay in memory and never pass through page status/commands.
 * @param {{identity:any,broker:any,setTimer?:typeof setInterval,clearTimer?:typeof clearInterval}} options */
export function bindLocalUacProof({
  identity,
  broker,
  setTimer = setInterval,
  clearTimer = clearInterval,
}) {
  if (!identity?.proofCredentials || !identity?.subscribe)
    return Object.assign(() => {}, {
      async flush() {
        throw fault('common.unavailable');
      },
    });
  let closed = false;
  /** @type {{generation:string,empNo:string,token:string}|null|undefined} */ let delivered;
  /** @type {{credential:any, dispatched:boolean, work:Promise<void>}|undefined} */ let active;
  function deliver(newPeer = false) {
    if (closed) return Promise.reject(fault('common.conflict'));
    const credential = identity.proofCredentials();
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
          // Snapshot discovery, never open_login or manual reconnect. An explicit
          // logout/disconnect suppresses recovery in the shell state machine.
          await broker.state.recoverConnection();
          check();
          if (!broker.state.ipcReady()) throw fault('common.unavailable');
        }
        job.dispatched = true;
        await broker.localUac(credential, check);
        check();
        if (credential && broker.state && !broker.state.ipcReady())
          throw fault('common.unavailable');
        delivered = credential ? { ...credential } : null;
      } catch {
        check(); // Don't leak transport or validation error details.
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
    if (!closed) void deliver(true).catch(() => {});
  });
  const timer = setTimer(() => {
    if (
      delivered !== undefined &&
      same(delivered, identity.proofCredentials()) &&
      broker.state?.ipcReady() &&
      broker.state.current()?.state === 'authenticated'
    )
      return;
    publish();
  }, 10000);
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
      void broker.localUac(null).catch(() => {});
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
