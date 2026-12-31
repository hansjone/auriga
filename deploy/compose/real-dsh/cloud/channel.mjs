import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hex = /^[0-9a-f]{64}$/;
const base64 = /^[a-zA-Z0-9_-]+$/;

export function deployment(env) {
  const {
    AURIGA_CLOUD_DEPLOYMENT_ID: deploymentId,
    AURIGA_CLOUD_IMAGE_ID: imageId,
    AURIGA_INSTANCE_ID: instanceId,
    AURIGA_TENANT_ID: tenantId,
  } = env;
  if (
    !uuid.test(instanceId) ||
    !uuid.test(tenantId) ||
    !hex.test(deploymentId) ||
    !/^sha256:[a-f0-9]{64}$/.test(imageId)
  )
    throw new Error('Invalid deployment identity');
  return { deploymentId, imageId, tenantId, instanceId };
}

export function publicKeys(path = '/run/auriga/edge/identity-keys.json') {
  try {
    const bytes = readFileSync(path);
    if (bytes.length > 16384) return [];
    const { keys } = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > 16) return [];
    const ids = new Set();
    return keys.map((k) => {
      if (
        !k ||
        k.kty !== 'OKP' ||
        k.crv !== 'Ed25519' ||
        k.alg !== 'EdDSA' ||
        k.use !== 'sig' ||
        k.d !== undefined ||
        !/^[A-Za-z0-9_.-]{1,128}$/.test(k.kid) ||
        ids.has(k.kid) ||
        typeof k.x !== 'string' ||
        !base64.test(k.x) ||
        k.x.length !== 43 ||
        Buffer.from(k.x, 'base64url').toString('base64url') !== k.x
      )
        throw new Error();
      ids.add(k.kid);
      return {
        kid: k.kid,
        x: k.x,
        key: createPublicKey({ key: k, format: 'jwk' }),
      };
    });
  } catch {
    return [];
  }
}

function decode(value) {
  const data = Buffer.from(value, 'base64url');
  if (data.toString('base64url') !== value) throw new Error();
  return JSON.parse(data.toString('utf8'));
}

// The challenge is unique for this accepted connection. A second frame
// cannot start another request or switch the actor of an existing stream.
export function authenticate(
  proof,
  site,
  challenge,
  keys,
  now = Math.floor(Date.now() / 1000),
) {
  try {
    if (
      typeof proof !== 'string' ||
      proof.length > 4096 ||
      !hex.test(challenge)
    )
      throw new Error();
    const parts = proof.split('.');
    if (parts.length !== 3 || !parts.every((s) => base64.test(s)))
      throw new Error();
    const [h, p, s] = parts;
    const header = decode(h);
    const signer = keys.find((k) => k.kid === header.kid);
    if (
      !signer ||
      header.typ !== 'auriga-id+jwt' ||
      header.alg !== 'EdDSA' ||
      !verify(
        null,
        Buffer.from(h + '.' + p),
        signer.key,
        Buffer.from(s, 'base64url'),
      )
    )
      throw new Error();
    const claims = decode(p);
    if (
      claims.iss !== 'auriga-edge' ||
      claims.pv !== 1 ||
      claims.aud !== 'cloud/' + site.instanceId + '/' + site.deploymentId ||
      claims.tid !== site.tenantId ||
      !uuid.test(claims.sub) ||
      !uuid.test(claims.sid) ||
      ![
        'LEASE',
        'SHARED',
        'PROXY',
        'CATALOG',
        'NETWORK',
        'PAUSE',
        'RESUME',
        'RESTART_SELF',
        'RESTART_ALL',
      ].includes(claims.htm) ||
      !['admin', 'portal'].includes(claims.mtyp) ||
      !Number.isSafeInteger(claims.iat) ||
      !Number.isSafeInteger(claims.exp) ||
      claims.iat > now + 5 ||
      claims.exp <= now ||
      claims.exp <= claims.iat ||
      claims.exp - claims.iat > 60 ||
      typeof claims.htu !== 'string'
    )
      throw new Error();
    const path = claims.htu.split('/');
    const catalog = claims.htm === 'CATALOG';
    const network = claims.htm === 'NETWORK';
    const control = claims.htm === 'PAUSE' || claims.htm === 'RESUME';
    if (
      path.length !== (catalog || network || control ? 5 : 4) ||
      ((claims.htm === 'SHARED' || claims.htm === 'RESTART_SELF') &&
        claims.mtyp !== 'portal') ||
      (claims.htm === 'RESTART_ALL' && claims.mtyp !== 'admin') ||
      (control &&
        (claims.mtyp !== 'admin' ||
          !/^(0|[1-9][0-9]{0,15})$/.test(path[4]) ||
          !Number.isSafeInteger(Number(path[4])))) ||
      ((catalog || network) &&
        ((claims.mtyp !== 'portal' && claims.mtyp !== 'admin') ||
          !hex.test(path[4]))) ||
      path[0] !== '' ||
      path[1] !== challenge ||
      !uuid.test(path[2]) ||
      !path[2].startsWith('ffffa7') ||
      (claims.mtyp === 'admin'
        ? path[3] !== '0'
        : !/^[1-9][0-9]{0,18}$/.test(path[3]))
    )
      throw new Error();
    return {
      route: path[2],
      revision: path[3],
      member: claims.sub,
      session: claims.sid,
      audience: claims.mtyp,
      operation: claims.htm,
      ...(catalog || network ? { nonce: path[4] } : {}),
      ...(control ? { accessRevision: Number(path[4]) } : {}),
    };
  } catch {
    throw new Error('Cloud admission rejected');
  }
}

export function send(socket, data) {
  if (
    socket.destroyed ||
    socket.writableEnded ||
    socket.writableLength > 512 * 1024
  )
    throw new Error('Control stream closed');
  socket.write(JSON.stringify(data) + '\n');
}

// Bounded line protocol, no generic method dispatch. A one-shot socket can
// be handed to the native relay only after its admission frame was consumed.
export function frames(socket, handle, once = false) {
  let pending = Buffer.alloc(0);
  function read(bytes) {
    try {
      pending = Buffer.concat([pending, bytes]);
      for (;;) {
        const end = pending.indexOf(10);
        if (end < 0) {
          if (pending.length > 65536) throw new Error();
          return;
        }
        if (end > 65536 || (once && end + 1 !== pending.length))
          throw new Error();
        const row = JSON.parse(pending.subarray(0, end).toString('utf8'));
        pending = pending.subarray(end + 1);
        if (once) {
          socket.pause();
          socket.off('data', read);
        }
        Promise.resolve(handle(row)).catch(() => socket.destroy());
        if (once) return;
      }
    } catch {
      socket.destroy();
    }
  }
  socket.on('data', read);
  socket.resume();
}
