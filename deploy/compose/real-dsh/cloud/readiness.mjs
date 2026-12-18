import { connect } from 'node:net';
import { lstatSync, unlinkSync } from 'node:fs';

// Only probe the fixed native listener. Do not follow a redirect, persist a
// cookie or include a launch URL in errors. Optional plugins need not work
// for the administrator to get back in and diagnose the problem.
export async function checkLogin(url, request = fetch, port = 7860) {
  const launch = new URL(url);
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    launch.origin !== 'http://127.0.0.1:' + port ||
    launch.username ||
    launch.password ||
    launch.pathname !== '/' ||
    !launch.searchParams.get('token')
  )
    throw new Error('Invalid native login');
  const options = { redirect: 'manual', signal: AbortSignal.timeout(5000) };
  const response = await request(launch, options);
  await response.body?.cancel();
  const cookie = response.headers
    .getSetCookie()
    .map((item) => item.split(';', 1)[0])
    .find((pair) => /^dsh-auth-[^=]+=.+/.test(pair));
  if (response.status !== 303 || !cookie)
    throw new Error('Native login failed');
  const root = await request(launch.origin + '/', {
    ...options,
    headers: { cookie },
  });
  if (
    root.status !== 200 ||
    !/^text\/html(?:\s*;|$)/i.test(root.headers.get('content-type')) ||
    !root.body
  ) {
    await root.body?.cancel();
    throw new Error('Native client unavailable');
  }
  // Match the pinned web shell checked by realDshPageOk. An HTML login
  // screen or a successful response from the wrong app is not a client.
  const chunks = [];
  let length = 0;
  for await (const chunk of root.body) {
    length += chunk.byteLength;
    if (length > 1024 * 1024) throw new Error('Native client unavailable');
    chunks.push(chunk);
  }
  const html = Buffer.concat(chunks).toString('utf8');
  if (
    !/<html[\s>]/i.test(html) ||
    !html.includes('__DSH_BOOT__') ||
    !/type=["']module["']/.test(html)
  )
    throw new Error('Native client unavailable');
  return cookie;
}

// A forced stop may leave an inode in the mounted directory. Refuse to
// replace a live listener or any other file in its place.
export async function clearStaleSocket(path) {
  const previous = lstatSync(path, { throwIfNoEntry: false });
  if (!previous) return;
  if (!previous.isSocket()) throw new Error('Invalid entry path');
  await new Promise((resolve, reject) => {
    const peer = connect(path);
    peer.on('error', (err) => {
      if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') resolve();
      else reject(new Error('Cannot check private entry'));
    });
    const busy = () => {
      peer.destroy();
      reject(new Error('Private entry busy'));
    };
    peer.setTimeout(2000, busy);
    peer.once('connect', busy);
  });
  const now = lstatSync(path, { throwIfNoEntry: false });
  if (!now) return;
  if (!now.isSocket() || now.dev !== previous.dev || now.ino !== previous.ino)
    throw new Error('Private entry changed');
  unlinkSync(path);
}
