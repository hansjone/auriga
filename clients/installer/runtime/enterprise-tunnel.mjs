import { once } from 'node:events';
import { request } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

const local = new BlockList();
local.addSubnet('127.0.0.0', 8, 'ipv4');
local.addAddress('0.0.0.0', 'ipv4');
local.addAddress('::', 'ipv6');
local.addAddress('::1', 'ipv6');
local.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');

/** @param {string} host */
function isLocal(host) {
  const name = host.toLowerCase().replace(/\.+$/, '');
  switch (isIP(name)) {
    case 4:
      return local.check(name, 'ipv4');
    case 6:
      return local.check(name, 'ipv6');
    default:
      return !name || name === 'localhost' || name.endsWith('.localhost');
  }
}

/** Use the original URL identity for TLS even when CONNECT pins an IP.
 * No application headers or credentials go into the CONNECT exchange.
 * @param {number} port
 * @param {URL} url
 * @param {string|undefined} pinned
 * @param {AbortSignal} signal
 */
export async function enterpriseTunnel(port, url, pinned, signal) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const destination = pinned ?? host;
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (pinned !== undefined && !isIP(pinned)) ||
    isLocal(host) ||
    isLocal(destination) ||
    url.port === '0'
  ) {
    throw Object.assign(new Error('Enterprise destination rejected'), {
      code: 'destination_not_allowed',
    });
  }
  const authority =
    (isIP(destination) === 6 ? '[' + destination + ']' : destination) +
    ':' +
    (url.port || '443');
  const connect = request({
    hostname: '127.0.0.1',
    port,
    method: 'CONNECT',
    path: authority,
    headers: { host: authority },
    agent: false,
    signal,
  });
  const ready = once(connect, 'connect');
  connect.end();
  const [response, socket, head] = await ready;
  if (response.statusCode !== 200 || head.length) {
    socket.destroy();
    throw new Error('Desktop proxy refused the tunnel');
  }
  try {
    signal.throwIfAborted();
    const secure = tlsConnect({
      socket,
      host,
      ...(isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: true,
    });
    await once(secure, 'secureConnect', { signal });
    return secure;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
