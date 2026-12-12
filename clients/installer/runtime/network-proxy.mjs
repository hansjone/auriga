/**
 * Auriga Desktop shell-owned network proxy controller, routing engine,
 * loopback routing proxy server, and controlled HTTP(S)/WS transport.
 *
 * Design invariants:
 * - Default mode is `direct` (ignores OS / inherited environment proxies).
 * - Loopback is local to the caller. Strict relays refuse host loopback.
 * - Layered config resolution:
 *     1) User override: <dataHome>/auriga/network-proxy.json (mode 0600)
 *     2) Bundled site defaults: <versionDir>/auriga/defaults.json -> networkProxy (no credentials)
 *     3) Builtin fallback: direct (no proxy)
 * - Zero external dependencies (Node built-ins only).
 */
import { Buffer } from 'node:buffer';
import dns from 'node:dns';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net, { BlockList, isIP } from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';
import { systemTool } from './system-tools.mjs';
import { boundSiteTrust, siteCaFor } from './platform-site-trust.mjs';

export const PROXY_SCHEMA_VERSION = 1;
export const MAX_PROXY_RULES = 200;
export const MAX_NO_PROXY_ENTRIES = 200;
export const MAX_DEFAULT_PROXY_FILE_BYTES = 65536;
export const BUILTIN_LOOPBACK_NO_PROXY = Object.freeze([
  'localhost',
  '127.0.0.1',
  '::1',
]);

export const BUILTIN_DEFAULT_PROXY_CONFIG = Object.freeze({
  schemaVersion: PROXY_SCHEMA_VERSION,
  mode: 'direct',
  globalProxy: '',
  noProxy: Object.freeze([]),
  rules: Object.freeze([]),
});

const STRIPPED_PROXY_ENV_KEYS = new Set([
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'npm_config_proxy',
  'npm_config_https_proxy',
  'npm_config_http_proxy',
  'node_use_env_proxy',
  'auriga_desktop_strict_proxy',
]);

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const CREDENTIAL_PLACEHOLDER = '__AURIGA_KEEP_PASSWORD__';

const LOOPBACK_BLOCKLIST = new BlockList();
LOOPBACK_BLOCKLIST.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK_BLOCKLIST.addAddress('::1', 'ipv6');
LOOPBACK_BLOCKLIST.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
const UNSPECIFIED = new BlockList();
UNSPECIFIED.addAddress('0.0.0.0', 'ipv4');
UNSPECIFIED.addAddress('::', 'ipv6');

function unspecified(host) {
  const family = isIP(host);
  return !!family && UNSPECIFIED.check(host, family === 6 ? 'ipv6' : 'ipv4');
}

function strictEndpoint(raw) {
  const host = raw && bareHost(new URL(raw).hostname);
  if (!host || !isIP(host) || unspecified(host))
    throw proxyError(
      'strictProxyAddress',
      '系统级强制执行要求代理使用有效 IP 地址',
    );
}

function proxyError(code, message) {
  return Object.assign(new Error(message ?? code), { code });
}

/**
 * Certificate verification failures → reason `tls_error`.
 * Source: Node.js OpenSSL Error Codes (time/trust/extension/name/usage/format).
 * Keep handshake resets / protocol mismatches in NETWORK_PROBE_ERROR_CODES.
 */
const TLS_CERT_ERROR_CODES = new Set([
  // Time validity
  'CERT_NOT_YET_VALID',
  'CERT_HAS_EXPIRED',
  'CRL_NOT_YET_VALID',
  'CRL_HAS_EXPIRED',
  'CERT_REVOKED',
  // Trust / chain
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_CHAIN_TOO_LONG',
  'UNABLE_TO_GET_CRL',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_UNTRUSTED',
  // Basic extension
  'INVALID_CA',
  'PATH_LENGTH_EXCEEDED',
  // Name
  'HOSTNAME_MISMATCH',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  // Usage / policy
  'INVALID_PURPOSE',
  'CERT_REJECTED',
  // Formatting / signature decode
  'CERT_SIGNATURE_FAILURE',
  'CRL_SIGNATURE_FAILURE',
  'ERROR_IN_CERT_NOT_BEFORE_FIELD',
  'ERROR_IN_CERT_NOT_AFTER_FIELD',
  'ERROR_IN_CRL_LAST_UPDATE_FIELD',
  'ERROR_IN_CRL_NEXT_UPDATE_FIELD',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_DECRYPT_CRL_SIGNATURE',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
]);

/** Connect/handshake resets and protocol mismatches → reason `network`. */
const NETWORK_PROBE_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

const TLS_HANDSHAKE_DISCONNECT_RE =
  /Client network socket disconnected before secure TLS connection was established|socket hang up/i;

/** @param {unknown} code */
export function safeProxyProbeErrorCode(code) {
  if (typeof code !== 'string') return undefined;
  return /^[A-Z0-9_]{1,64}$/i.test(code) ? code : undefined;
}

/**
 * Classify a probe failure without leaking raw exception text.
 * Proxy-phase codes (`proxy_*`) stay as proxy reasons; cert codes are
 * `tls_error`; handshake resets / protocol mismatches are `network`.
 * @param {any} err
 * @returns {{ reason: string, errorCode?: string }}
 */
export function classifyProxyProbeError(err) {
  const code = String(err?.code ?? err?.cause?.code ?? '');
  const message = String(err?.message ?? '');
  const safeCode = safeProxyProbeErrorCode(code);
  let reason = 'network';
  /** @type {string|undefined} */
  let errorCode = safeCode;

  if (
    code === 'timeout' ||
    err?.name === 'TimeoutError' ||
    err?.name === 'AbortError'
  ) {
    reason = 'timeout';
  } else if (code === 'proxy_auth_required') {
    reason = 'proxy_auth_required';
  } else if (code === 'proxy_unreachable' || code === 'proxy_error') {
    reason = 'proxy_unreachable';
  } else if (code === 'proxy_loop') {
    reason = 'proxy_loop';
  } else if (TLS_CERT_ERROR_CODES.has(code)) {
    reason = 'tls_error';
  } else if (
    NETWORK_PROBE_ERROR_CODES.has(code) ||
    TLS_HANDSHAKE_DISCONNECT_RE.test(message)
  ) {
    reason = 'network';
    if (!errorCode && TLS_HANDSHAKE_DISCONNECT_RE.test(message)) {
      errorCode = 'TLS_HANDSHAKE_DISCONNECTED';
    }
  }

  return errorCode ? { reason, errorCode } : { reason };
}

function bareHost(hostname) {
  return String(hostname ?? '')
    .trim()
    .replace(/^\[|\]$/g, '');
}

/**
 * Create an HTTP/HTTPS Agent that explicitly bypasses Node's built-in
 * environment proxy resolution (Node 24+ `proxyEnv: {}`).
 */
export function createDirectHttpAgent(options = {}) {
  return new http.Agent({ proxyEnv: {}, ...options });
}

export function createDirectHttpsAgent(options = {}) {
  return new https.Agent({ proxyEnv: {}, ...options });
}

/**
 * Walk every existing ancestor segment of `absPath` to ensure no symlink
 * sits in the path hierarchy.
 * @param {string} absPath
 */
function assertNoSymlinkPath(absPath) {
  let cur = resolvePath(absPath);
  for (;;) {
    const st = lstatSync(cur);
    if (st.isSymbolicLink()) {
      throw proxyError('invalidProxyFile', '默认代理文件路径包含符号链接');
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
}

/**
 * Read a regular, non-symlink JSON file from a single file descriptor with a
 * strict byte ceiling (`maxBytes + 1` buffer) to avoid TOCTOU races and
 * symlink traversal.
 * @param {string} file
 * @param {number} [maxBytes]
 */
export function readBoundedJsonFile(
  file,
  maxBytes = MAX_DEFAULT_PROXY_FILE_BYTES,
) {
  const abs = resolvePath(String(file));
  assertNoSymlinkPath(abs);
  const lst = lstatSync(abs, { bigint: true });
  if (!lst.isFile() || lst.isSymbolicLink()) {
    throw proxyError('invalidProxyFile', '默认代理文件必须是普通文件');
  }
  const flags =
    fsConstants.O_RDONLY |
    (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);
  const fd = openSync(abs, flags);
  try {
    const fst = fstatSync(fd, { bigint: true });
    if (
      !fst.isFile() ||
      fst.dev !== lst.dev ||
      fst.ino !== lst.ino ||
      fst.size > BigInt(maxBytes)
    ) {
      throw proxyError('invalidProxyFile', '默认代理文件无效或超过大小上限');
    }
    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let offset = 0;
    while (offset < buf.length) {
      const n = readSync(fd, buf, offset, buf.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    if (offset > maxBytes) {
      throw proxyError('invalidProxyFile', '默认代理文件超过大小上限');
    }
    return JSON.parse(buf.subarray(0, offset).toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

/**
 * Strip all inherited host/system proxy variables from an environment object.
 * @param {Record<string, string | undefined>} base
 * @returns {Record<string, string | undefined>}
 */
export function stripSystemProxyEnv(base = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(base)) {
    if (STRIPPED_PROXY_ENV_KEYS.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Normalize and validate an HTTP/HTTPS proxy URL.
 * Empty string is allowed when `optional` is true.
 * @param {unknown} input
 * @param {{ optional?: boolean, allowCredentials?: boolean }} [options]
 * @returns {string}
 */
export function normalizeProxyUrl(
  input,
  { optional = false, allowCredentials = true } = {},
) {
  if (input === undefined || input === null || input === '') {
    if (optional) return '';
    throw proxyError('invalidProxyUrl', '代理地址不能为空');
  }
  if (typeof input !== 'string' || input.length > 2048) {
    throw proxyError('invalidProxyUrl', '代理地址格式无效');
  }
  const trimmed = input.trim();
  if (!trimmed) {
    if (optional) return '';
    throw proxyError('invalidProxyUrl', '代理地址不能为空');
  }
  if (/[\r\n\0\s]/.test(trimmed)) {
    throw proxyError('invalidProxyUrl', '代理地址不能包含空白或控制字符');
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw proxyError('invalidProxyUrl', '代理地址格式无效');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw proxyError('invalidProxyUrl', '仅支持 http:// 或 https:// 代理');
  }
  if (
    !url.hostname ||
    url.search ||
    url.hash ||
    (url.pathname && url.pathname !== '/')
  ) {
    throw proxyError('invalidProxyUrl', '代理地址不能包含路径、查询参数或片段');
  }
  if (!allowCredentials && (url.username || url.password)) {
    throw proxyError('invalidProxyUrl', '内置默认代理不允许包含用户名或密码');
  }
  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch {
    throw proxyError('invalidProxyUrl', '代理用户名或密码包含无效的百分号编码');
  }
  const port = url.port
    ? Number(url.port)
    : url.protocol === 'https:'
      ? 443
      : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw proxyError('invalidProxyUrl', '代理端口无效');
  }
  const auth =
    url.username || url.password
      ? `${url.username}${url.password ? ':' + url.password : ''}@`
      : '';
  const explicitPort = url.port ? `:${url.port}` : '';
  return `${url.protocol}//${auth}${url.hostname}${explicitPort}`;
}

/**
 * Mask password in a proxy URL for UI / logs / diagnostics.
 * @param {string} raw
 * @returns {{ display: string, hasPassword: boolean }}
 */
export function maskProxyUrl(raw) {
  if (!raw) return { display: '', hasPassword: false };
  try {
    const url = new URL(raw);
    const hasPassword = Boolean(url.password);
    if (!url.username && !url.password) {
      return {
        display: `${url.protocol}//${url.hostname}${url.port ? ':' + url.port : ''}`,
        hasPassword: false,
      };
    }
    const auth = hasPassword ? `${url.username}:***` : url.username;
    return {
      display: `${url.protocol}//${auth}@${url.hostname}${url.port ? ':' + url.port : ''}`,
      hasPassword,
    };
  } catch {
    return { display: '', hasPassword: false };
  }
}

/**
 * Validate a domain / wildcard suffix / IP (IPv4/IPv6) / CIDR match pattern.
 * @param {unknown} input
 * @returns {string}
 */
export function normalizeMatchPattern(input) {
  if (typeof input !== 'string') {
    throw proxyError('invalidPattern', '匹配规则必须是字符串');
  }
  const raw = input.trim().toLowerCase();
  if (!raw || raw.length > 255 || /[\s\\?#@"'`\r\n\0]/.test(raw)) {
    throw proxyError('invalidPattern', `无效的域名或网段规则: ${input}`);
  }
  if (raw.includes('://')) {
    throw proxyError(
      'invalidPattern',
      '规则请填写域名、IP 或 CIDR，不要包含协议头',
    );
  }
  // 1. CIDR check (IPv4 or IPv6)
  if (raw.includes('/')) {
    const [ipPart, prefixPart, extra] = raw.split('/');
    if (extra !== undefined || !/^\d{1,3}$/.test(prefixPart)) {
      throw proxyError('invalidPattern', `无效的 CIDR 规则: ${input}`);
    }
    const bareIp = bareHost(ipPart);
    const family = isIP(bareIp);
    const prefix = Number(prefixPart);
    if (
      (family === 4 && prefix >= 0 && prefix <= 32) ||
      (family === 6 && prefix >= 0 && prefix <= 128)
    ) {
      return `${bareIp}/${prefix}`;
    }
    throw proxyError('invalidPattern', `无效的 CIDR 规则: ${input}`);
  }
  // 2. Bare or bracketed IP (IPv4 or IPv6)
  const bareIp = bareHost(raw);
  if (isIP(bareIp)) return bareIp;

  // Remaining forms must be domain/wildcard hostnames (no colons or slashes)
  if (raw.includes(':') || raw.includes('/')) {
    throw proxyError('invalidPattern', `无效的域名规则: ${input}`);
  }

  // 3. Wildcard suffix: *.example.com or .example.com
  if (raw.startsWith('*.') || raw.startsWith('.')) {
    const suffix = raw.startsWith('*.') ? raw.slice(2) : raw.slice(1);
    if (!suffix || suffix.includes('*') || !isValidHostname(suffix)) {
      throw proxyError('invalidPattern', `无效的通配域名规则: ${input}`);
    }
    return `*.${suffix}`;
  }

  // 4. Exact hostname
  if (raw.includes('*') || !isValidHostname(raw)) {
    throw proxyError('invalidPattern', `无效的域名规则: ${input}`);
  }
  return raw;
}

function isValidHostname(host) {
  if (
    !host ||
    host.length > 253 ||
    host.startsWith('.') ||
    host.endsWith('.')
  ) {
    return false;
  }
  const labels = host.split('.');
  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  );
}

/**
 * Restore masked password placeholder from previous config when editing in UI.
 * @param {string} incoming
 * @param {string} previous
 */
function preserveMaskedPassword(incoming, previous) {
  if (!incoming || !previous) return incoming;
  try {
    const nextUrl = new URL(incoming);
    const prevUrl = new URL(previous);
    const maskedToken = decodeURIComponent(nextUrl.password);
    if (
      (maskedToken === '***' || maskedToken === CREDENTIAL_PLACEHOLDER) &&
      nextUrl.protocol === prevUrl.protocol &&
      nextUrl.hostname === prevUrl.hostname &&
      nextUrl.port === prevUrl.port &&
      nextUrl.username === prevUrl.username &&
      prevUrl.password
    ) {
      nextUrl.password = prevUrl.password;
      return normalizeProxyUrl(nextUrl.href);
    }
  } catch {
    // Let normalizeProxyUrl handle invalid inputs.
  }
  return incoming;
}

/**
 * Validate and normalize a full proxy config object.
 * @param {unknown} input
 * @param {ReturnType<typeof validateProxyConfig> | null} [previous]
 * @param {{ allowCredentials?: boolean }} [options]
 */
export function validateProxyConfig(
  input,
  previous = null,
  { allowCredentials = true } = {},
) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw proxyError('invalidSettings', '代理配置格式无效');
  }
  const obj = /** @type {Record<string, unknown>} */ (input);
  const schemaVersion = obj.schemaVersion ?? PROXY_SCHEMA_VERSION;
  if (schemaVersion !== PROXY_SCHEMA_VERSION) {
    throw proxyError('invalidSettings', '不支持的代理配置版本');
  }
  if (!['direct', 'proxy', 'system', 'strict'].includes(obj.mode)) {
    throw proxyError(
      'invalidSettings',
      '代理模式必须为 direct、proxy、system 或 strict',
    );
  }

  const rawGlobal =
    typeof obj.globalProxy === 'string' && previous?.globalProxy
      ? preserveMaskedPassword(obj.globalProxy, previous.globalProxy)
      : obj.globalProxy;
  const globalProxy = normalizeProxyUrl(rawGlobal ?? '', {
    optional: true,
    allowCredentials,
  });

  const rawNoProxy = obj.noProxy ?? [];
  if (!Array.isArray(rawNoProxy) || rawNoProxy.length > MAX_NO_PROXY_ENTRIES) {
    throw proxyError('invalidSettings', '直连例外列表无效或超过上限');
  }
  const noProxySet = new Set();
  for (const item of rawNoProxy) {
    if (typeof item === 'string' && !item.trim()) continue;
    noProxySet.add(normalizeMatchPattern(item));
  }

  const rawRules = obj.rules ?? [];
  if (!Array.isArray(rawRules) || rawRules.length > MAX_PROXY_RULES) {
    throw proxyError('invalidSettings', '域名规则列表无效或超过上限');
  }
  const prevById = new Map((previous?.rules ?? []).map((r) => [r.id, r]));
  const seenIds = new Set();
  const rules = [];
  for (let i = 0; i < rawRules.length; i += 1) {
    const item = rawRules[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw proxyError('invalidSettings', '域名规则项格式无效');
    }
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 64)
        : `rule-${i + 1}`;
    if (seenIds.has(id)) {
      throw proxyError('invalidSettings', `重复的规则 ID: ${id}`);
    }
    seenIds.add(id);
    const enabled = item.enabled !== false;
    const pattern = normalizeMatchPattern(item.pattern);
    if (item.action !== 'proxy' && item.action !== 'direct') {
      throw proxyError('invalidSettings', '规则动作必须为 proxy 或 direct');
    }
    let proxy = '';
    if (item.action === 'proxy') {
      const prevRule = prevById.get(id);
      const candidate =
        typeof item.proxy === 'string' && prevRule?.proxy
          ? preserveMaskedPassword(item.proxy, prevRule.proxy)
          : item.proxy;
      proxy = normalizeProxyUrl(candidate, {
        optional: false,
        allowCredentials,
      });
    }
    rules.push({ id, enabled, pattern, action: item.action, proxy });
  }

  if (obj.mode === 'strict') {
    // Only the host resolves explicit direct destinations. Proxy endpoints
    // never need a bootstrap DNS lookup and a default route is mandatory.
    strictEndpoint(globalProxy);
    const validateException = (pattern) => {
      if (/\/0+$/.test(pattern))
        throw proxyError('invalidPattern', '系统级强制执行不允许全网直连');
    };
    for (const entry of noProxySet) validateException(entry);
    for (const rule of rules) {
      if (rule.action === 'direct') validateException(rule.pattern);
      else strictEndpoint(rule.proxy);
    }
  }

  return {
    schemaVersion: PROXY_SCHEMA_VERSION,
    mode: obj.mode,
    globalProxy,
    noProxy: [...noProxySet],
    rules,
  };
}

/**
 * Redact passwords before returning config to settings UI or diagnostics.
 * @param {ReturnType<typeof validateProxyConfig>} config
 */
export function redactProxyConfig(config) {
  const globalMasked = maskProxyUrl(config.globalProxy);
  return {
    schemaVersion: config.schemaVersion,
    mode: config.mode,
    globalProxy: globalMasked.display,
    globalProxyHasPassword: globalMasked.hasPassword,
    noProxy: [...config.noProxy],
    rules: config.rules.map((rule) => {
      const masked = maskProxyUrl(rule.proxy);
      return {
        id: rule.id,
        enabled: rule.enabled,
        pattern: rule.pattern,
        action: rule.action,
        proxy: masked.display,
        hasPassword: masked.hasPassword,
      };
    }),
  };
}

// ------------------------------------------------------------ routing engine

/**
 * Built-in loopback protection: never proxy local endpoints.
 * Handles localhost, trailing-dot localhost., 127.0.0.0/8, ::1, and
 * IPv4-mapped IPv6 loopback (e.g. ::ffff:127.0.0.1 / ::ffff:7f00:1).
 * @param {string} hostname
 */
export function isLoopbackHost(hostname) {
  const host = bareHost(hostname).toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true;
  }
  const family = isIP(host);
  if (family === 4) {
    return LOOPBACK_BLOCKLIST.check(host, 'ipv4');
  }
  if (family === 6) {
    return LOOPBACK_BLOCKLIST.check(host, 'ipv6');
  }
  return false;
}

/**
 * Check if a target hostname matches a normalized pattern.
 * @param {string} targetHost
 * @param {string} pattern
 */
export function matchesPattern(targetHost, pattern) {
  const host = bareHost(targetHost).toLowerCase().replace(/\.+$/, '');
  if (!host || !pattern) return false;

  if (pattern.includes('/')) {
    const [ipPart, prefixStr] = pattern.split('/');
    const ipFamily = isIP(ipPart);
    const hostFamily = isIP(host);
    if (!ipFamily || ipFamily !== hostFamily) return false;
    const list = new BlockList();
    list.addSubnet(ipPart, Number(prefixStr), ipFamily === 4 ? 'ipv4' : 'ipv6');
    return list.check(host, hostFamily === 4 ? 'ipv4' : 'ipv6');
  }

  const patIpFamily = isIP(pattern);
  if (patIpFamily) {
    const hostFamily = isIP(host);
    if (patIpFamily !== hostFamily) return false;
    const list = new BlockList();
    list.addAddress(pattern, patIpFamily === 4 ? 'ipv4' : 'ipv6');
    return list.check(host, hostFamily === 4 ? 'ipv4' : 'ipv6');
  }

  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1); // '.example.com'
    return host.endsWith(suffix) && host.length > suffix.length;
  }

  return host === pattern;
}

// ------------------------------------------------------------ system proxy

const WINDOWS_INTERNET_SETTINGS_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const SYSTEM_PROXY_CACHE_TTL_MS = 5000;
let systemProxyCache = { expiresAt: 0, value: null };

function safeNormalizeSystemProxyUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  try {
    return normalizeProxyUrl(withScheme, { optional: true });
  } catch {
    return '';
  }
}

export function parseWindowsProxyServer(raw) {
  const result = { httpProxy: '', httpsProxy: '', globalProxy: '' };
  if (typeof raw !== 'string' || !raw.trim()) return result;
  const trimmed = raw.trim();
  if (!trimmed.includes('=')) {
    const normalized = safeNormalizeSystemProxyUrl(trimmed);
    if (normalized) {
      result.globalProxy = normalized;
      result.httpProxy = normalized;
      result.httpsProxy = normalized;
    }
    return result;
  }
  for (const part of trimmed.split(';')) {
    const seg = part.trim();
    if (!seg) continue;
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    const proto = seg.slice(0, eq).trim().toLowerCase();
    const addr = seg.slice(eq + 1).trim();
    const normalized = safeNormalizeSystemProxyUrl(addr);
    if (!normalized) continue;
    if (proto === 'http') result.httpProxy = normalized;
    else if (proto === 'https') result.httpsProxy = normalized;
  }
  result.globalProxy = result.httpsProxy || result.httpProxy || '';
  return result;
}

function windowsOverrideToPattern(raw) {
  let item = raw.trim();
  if (!item) return null;
  // Strip trailing :port on single host / IPv4 entries (never touch IPv6).
  const portMatch = /^([^:[\]]+):(\d{1,5})$/.exec(item);
  if (portMatch) {
    const port = Number(portMatch[2]);
    if (port >= 1 && port <= 65535) item = portMatch[1];
  }
  // Translate Windows IPv4 wildcard prefixes (e.g. 198.51.*, 203.0.113.*, 192.*.*.*)
  // into standard IPv4 CIDRs so intranet hosts honor OS ProxyOverride bypass lists.
  if (item.includes('*')) {
    const parts = item.split('.');
    if (parts.length >= 2 && parts.length <= 4) {
      const firstStar = parts.indexOf('*');
      if (
        firstStar >= 1 &&
        parts.slice(firstStar).every((seg) => seg === '*') &&
        parts
          .slice(0, firstStar)
          .every((seg) => /^\d{1,3}$/.test(seg) && Number(seg) <= 255)
      ) {
        const octets = parts.slice(0, firstStar).map((seg) => Number(seg));
        const padded = [...octets, ...Array(4 - octets.length).fill(0)];
        return `${padded.join('.')}/${octets.length * 8}`;
      }
    }
  }
  return item;
}

export function parseWindowsProxyOverride(raw) {
  const noProxy = [];
  let bypassLocal = false;
  if (typeof raw !== 'string' || !raw.trim()) {
    return { noProxy, bypassLocal };
  }
  const seen = new Set();
  for (const token of raw.split(/[;,]/)) {
    const item = token.trim();
    if (!item) continue;
    if (item.toLowerCase() === '<local>') {
      bypassLocal = true;
      continue;
    }
    const candidate = windowsOverrideToPattern(item);
    if (!candidate) continue;
    try {
      const normalized = normalizeMatchPattern(candidate);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        noProxy.push(normalized);
      }
    } catch {
      /* ignore Windows-specific wildcard entries that cannot map to a pattern */
    }
  }
  return { noProxy, bypassLocal };
}

function queryWindowsInternetSettings() {
  const res = spawnSync(
    systemTool('reg'),
    ['query', WINDOWS_INTERNET_SETTINGS_KEY],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 },
  );
  if (res.error || res.status !== 0 || !res.stdout) return null;
  let proxyEnable = false;
  let proxyServer = '';
  let proxyOverride = '';
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s+REG_[A-Z_]+\s+(.*)$/);
    if (!m) continue;
    const [, name, val] = m;
    const lower = name.toLowerCase();
    if (lower === 'proxyenable') {
      const parsed = Number.parseInt(val.trim(), 16);
      proxyEnable = Number.isFinite(parsed) ? parsed !== 0 : val.trim() === '1';
    } else if (lower === 'proxyserver') {
      proxyServer = val.trim();
    } else if (lower === 'proxyoverride') {
      proxyOverride = val.trim();
    }
  }
  return { proxyEnable, proxyServer, proxyOverride };
}

function readEnvProxy(env) {
  if (!env || typeof env !== 'object') return null;
  const pick = (name) => {
    for (const [k, v] of Object.entries(env)) {
      if (k.toLowerCase() === name && typeof v === 'string' && v.trim()) {
        return v.trim();
      }
    }
    return '';
  };
  const httpsProxy = safeNormalizeSystemProxyUrl(pick('https_proxy'));
  const httpProxy = safeNormalizeSystemProxyUrl(pick('http_proxy'));
  const globalProxy = httpsProxy || httpProxy;
  if (!globalProxy) return null;
  const { noProxy, bypassLocal } = parseWindowsProxyOverride(pick('no_proxy'));
  return {
    enabled: true,
    httpProxy: httpProxy || globalProxy,
    httpsProxy: httpsProxy || globalProxy,
    globalProxy,
    noProxy,
    bypassLocal,
    source: 'env',
  };
}

/**
 * Read OS / environment proxy settings for `mode: 'system'`.
 * On Windows, queries HKCU\...\Internet Settings (ProxyEnable/ProxyServer/ProxyOverride)
 * and falls back to HTTP_PROXY/HTTPS_PROXY/NO_PROXY environment variables when enabled.
 */
export function readSystemProxy({
  platform = process.platform,
  env = process.env,
  readRegistry,
  allowEnvFallback = true,
} = {}) {
  if (platform === 'win32') {
    let reg = null;
    try {
      reg = (readRegistry ?? queryWindowsInternetSettings)();
    } catch {
      reg = null;
    }
    if (reg && reg.proxyEnable) {
      const parsed = parseWindowsProxyServer(reg.proxyServer);
      if (parsed.globalProxy || parsed.httpProxy || parsed.httpsProxy) {
        const { noProxy, bypassLocal } = parseWindowsProxyOverride(
          reg.proxyOverride,
        );
        return {
          enabled: true,
          ...parsed,
          noProxy,
          bypassLocal,
          source: 'windows_registry',
        };
      }
    }
  }
  if (allowEnvFallback) {
    const envProxy = readEnvProxy(env);
    if (envProxy) return envProxy;
  }
  return {
    enabled: false,
    httpProxy: '',
    httpsProxy: '',
    globalProxy: '',
    noProxy: [],
    bypassLocal: false,
    source: 'none',
  };
}

function getCachedSystemProxy() {
  const now = Date.now();
  if (systemProxyCache.value && now < systemProxyCache.expiresAt) {
    return systemProxyCache.value;
  }
  const value = readSystemProxy();
  systemProxyCache = { expiresAt: now + SYSTEM_PROXY_CACHE_TTL_MS, value };
  return value;
}

/**
 * Deterministic proxy resolution:
 *  1) Strict sessions reject relay-to-host traffic and require a default proxy.
 *     Other modes keep built-in loopback direct.
 *  2) mode === 'direct' -> direct
 *  3) rules (ordered, enabled only, first match wins)
 *  4) noProxy -> direct
 *  5) mode === 'system' -> OS / env proxy (respecting bypassLocal & system noProxy)
 *  6) globalProxy -> proxy (if set) else direct
 *
 * @param {string} targetHost
 * @param {number | undefined} targetPort
 * @param {ReturnType<typeof validateProxyConfig>} config
 * @param {{ selfPort?: number, protocol?: string, systemProxy?: ReturnType<typeof readSystemProxy> }} [options]
 * @returns {{ action: 'direct' | 'proxy', proxy: string, matchedBy: string, ruleId?: string }}
 */
export function resolveProxy(
  targetHost,
  targetPort,
  config,
  { selfPort, protocol = 'https:', systemProxy } = {},
) {
  const host = bareHost(targetHost).toLowerCase().replace(/\.+$/, '');

  if (selfPort && isLoopbackHost(host) && Number(targetPort) === selfPort) {
    throw proxyError('proxy_loop', '目标地址不能指向客户端本地分流端口');
  }

  const strict = config?.mode === 'strict';
  if (strict) {
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(protocol))
      throw proxyError('invalidTarget', '不支持的代理协议');
    // A request sent *through* the router must never use it as a bridge to
    // arbitrary host services. Local UI traffic stays in its own namespace.
    if (isLoopbackHost(host)) {
      if (selfPort || (!isIP(host) && host !== 'localhost'))
        throw proxyError('strictProxyBlocked', '禁止代理转发到本机');
      return { action: 'direct', proxy: '', matchedBy: 'builtin_loopback' };
    }
    if (unspecified(host) || (!isIP(host) && !isValidHostname(host)))
      throw proxyError('strictProxyBlocked', '目标地址无效');
    strictEndpoint(config.globalProxy);
  }
  if (isLoopbackHost(host)) {
    return { action: 'direct', proxy: '', matchedBy: 'builtin_loopback' };
  }
  if (!strict && config?.mode !== 'proxy' && config?.mode !== 'system') {
    return { action: 'direct', proxy: '', matchedBy: 'mode_direct' };
  }

  const checkLoop = (proxyStr) => {
    if (strict) strictEndpoint(proxyStr);
    if (!selfPort || !proxyStr) return;
    try {
      const u = new URL(proxyStr);
      const p = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      if (isLoopbackHost(u.hostname) && p === selfPort) {
        throw proxyError('proxy_loop', '代理地址不能指向客户端本地分流端口');
      }
    } catch (err) {
      if (err?.code === 'proxy_loop') throw err;
    }
  };

  for (const rule of config.rules ?? []) {
    if (!rule.enabled) continue;
    if (matchesPattern(host, rule.pattern)) {
      if (rule.action === 'direct') {
        return {
          action: 'direct',
          proxy: '',
          matchedBy: `rule:${rule.pattern}`,
          ruleId: rule.id,
        };
      }
      checkLoop(rule.proxy);
      return {
        action: 'proxy',
        proxy: rule.proxy,
        matchedBy: `rule:${rule.pattern}`,
        ruleId: rule.id,
      };
    }
  }

  for (const entry of config.noProxy ?? []) {
    if (matchesPattern(host, entry)) {
      return {
        action: 'direct',
        proxy: '',
        matchedBy: `noProxy:${entry}`,
      };
    }
  }

  if (config.mode === 'system') {
    const sys = systemProxy ?? getCachedSystemProxy();
    if (!sys?.enabled) {
      return { action: 'direct', proxy: '', matchedBy: 'system_direct' };
    }
    if (sys.bypassLocal && !host.includes('.') && !isIP(host)) {
      return { action: 'direct', proxy: '', matchedBy: 'system_bypass_local' };
    }
    for (const entry of sys.noProxy ?? []) {
      if (matchesPattern(host, entry)) {
        return {
          action: 'direct',
          proxy: '',
          matchedBy: `system_noProxy:${entry}`,
        };
      }
    }
    const isSecure = protocol === 'https:' || protocol === 'wss:';
    const chosen = isSecure
      ? sys.httpsProxy || sys.globalProxy || sys.httpProxy
      : sys.httpProxy || sys.globalProxy || sys.httpsProxy;
    if (chosen) {
      checkLoop(chosen);
      return {
        action: 'proxy',
        proxy: chosen,
        matchedBy: 'systemProxy',
      };
    }
    return { action: 'direct', proxy: '', matchedBy: 'system_direct' };
  }

  if (config.globalProxy) {
    checkLoop(config.globalProxy);
    return {
      action: 'proxy',
      proxy: config.globalProxy,
      matchedBy: 'globalProxy',
    };
  }

  return { action: 'direct', proxy: '', matchedBy: 'default_direct' };
}

// ------------------------------------------------------------ layered store

export function userProxyConfigPath(dataHome) {
  return join(dataHome, 'auriga', 'network-proxy.json');
}

export function bundledDefaultsPath(versionDir) {
  return versionDir ? join(versionDir, 'auriga', 'defaults.json') : null;
}

function fileStamp(path) {
  if (!path) return 'none';
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

// A previous generation of the launcher can apply a package and start its
// worker before the launcher itself is replaced. Those launchers only
// understand the original modes. Enforcement is explicitly user-enabled.
export function validateBundledProxyConfig(input) {
  if (input?.mode === 'strict')
    throw proxyError(
      'invalidSettings',
      '系统级强制执行需要用户在客户端启用，不能作为安装包默认值',
    );
  return validateProxyConfig(input, null, { allowCredentials: false });
}

function readBundledProxyDefault(defaultsFile) {
  if (!defaultsFile || !existsSync(defaultsFile)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(defaultsFile, 'utf8'));
    if (!parsed?.networkProxy) return null;
    return validateBundledProxyConfig(parsed.networkProxy);
  } catch {
    if (parsed?.networkProxy?.mode === 'strict') throw strictProxyFailure();
    return null;
  }
}

function strictProxyFailure() {
  return proxyError(
    'desktop.strict_proxy_invalid',
    '强制代理配置缺失或无效，已停止联网',
  );
}

function writeJsonAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Create a layered, hot-reloading proxy configuration controller.
 * Resolution order: user override > bundled defaults.json > builtin direct.
 *
 * @param {{ dataHome: string, defaultsFile?: string | null, onChange?: (snapshot: any) => void }} options
 */
export function createProxyConfigStore({
  dataHome,
  defaultsFile = null,
  onChange,
} = {}) {
  const userFile = userProxyConfigPath(dataHome);
  // Write this intent before enabling strict mode and remove it last when
  // explicitly disabling. Interrupted writes and corrupt JSON fail closed.
  const intentFile = userFile + '.strict';
  let cache = null;

  function loadFresh() {
    let required = false;
    try {
      lstatSync(intentFile);
      required = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw strictProxyFailure();
    }
    const userStamp = fileStamp(userFile);
    const defStamp = fileStamp(defaultsFile);
    if (
      !required &&
      cache &&
      cache.userStamp === userStamp &&
      cache.defStamp === defStamp
    ) {
      return cache.value;
    }

    const bundled = readBundledProxyDefault(defaultsFile);
    const fallbackConfig = bundled ?? {
      schemaVersion: PROXY_SCHEMA_VERSION,
      mode: 'direct',
      globalProxy: '',
      noProxy: [],
      rules: [],
    };
    const fallbackSource = bundled ? 'bundled' : 'builtin';

    let config = fallbackConfig;
    let source = fallbackSource;
    let degraded = false;

    if (userStamp !== 'missing') {
      let input;
      try {
        input = JSON.parse(readFileSync(userFile, 'utf8'));
        config = validateProxyConfig(input);
        source = 'user';
      } catch {
        if (required || input?.mode === 'strict') throw strictProxyFailure();
        // Corrupt user override safely falls back without blocking launch or reverting to OS proxy.
        config = fallbackConfig;
        source = fallbackSource;
        degraded = true;
      }
    }

    if (required && (source !== 'user' || config.mode !== 'strict'))
      throw strictProxyFailure();
    const value = {
      config,
      source,
      hasBundledDefault: Boolean(bundled),
      degraded,
    };
    cache = required ? null : { userStamp, defStamp, value };
    return value;
  }

  return {
    userFile,
    defaultsFile,
    get() {
      return loadFresh();
    },
    snapshot() {
      const current = loadFresh();
      return {
        ...redactProxyConfig(current.config),
        source: current.source,
        hasBundledDefault: current.hasBundledDefault,
        degraded: current.degraded,
        builtinNoProxy: [...BUILTIN_LOOPBACK_NO_PROXY],
      };
    },
    save(input) {
      const previous = loadFresh().config;
      const validated = validateProxyConfig(input, previous);
      if (validated.mode === 'strict')
        writeJsonAtomic(intentFile, { required: true });
      writeJsonAtomic(userFile, validated);
      if (validated.mode !== 'strict') rmSync(intentFile, { force: true });
      cache = null;
      const next = loadFresh();
      onChange?.(next);
      return this.snapshot();
    },
    reset() {
      rmSync(userFile, { force: true });
      rmSync(intentFile, { force: true });
      cache = null;
      const next = loadFresh();
      onChange?.(next);
      return this.snapshot();
    },
  };
}

// ------------------------------------------------------------ upstream tunnel

export function buildProxyAuthHeader(proxyUrl) {
  if (!proxyUrl.username && !proxyUrl.password) return undefined;
  let user = '';
  let pass = '';
  try {
    user = decodeURIComponent(proxyUrl.username);
    pass = decodeURIComponent(proxyUrl.password);
  } catch {
    throw proxyError('invalidProxyUrl', '代理凭据编码无效');
  }
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

/**
 * Establish a raw TCP tunnel to `targetHost:targetPort` through an upstream HTTP or HTTPS proxy
 * using the HTTP CONNECT method.
 *
 * @param {string} proxyUrlStr
 * @param {string} targetHost
 * @param {number} targetPort
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ socket: net.Socket, buffered: Buffer }>}
 */
export function connectViaHttpProxy(
  proxyUrlStr,
  targetHost,
  targetPort,
  { timeoutMs = 15_000, signal } = {},
) {
  let proxyUrl;
  let authHeader;
  try {
    proxyUrl = new URL(proxyUrlStr);
    authHeader = buildProxyAuthHeader(proxyUrl);
  } catch (err) {
    return Promise.reject(
      err?.code ? err : proxyError('invalidProxyUrl', '代理地址无效'),
    );
  }
  const proxyHost = bareHost(proxyUrl.hostname);
  const proxyPort = proxyUrl.port
    ? Number(proxyUrl.port)
    : proxyUrl.protocol === 'https:'
      ? 443
      : 80;
  const cleanTarget = bareHost(targetHost);
  const hostHeader =
    isIP(cleanTarget) === 6
      ? `[${cleanTarget}]:${targetPort}`
      : `${cleanTarget}:${targetPort}`;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(proxyError('aborted', '连接已取消'));
      return;
    }

    let settled = false;
    let headerBuf = Buffer.alloc(0);

    const socket =
      proxyUrl.protocol === 'https:'
        ? tls.connect({
            host: proxyHost,
            port: proxyPort,
            servername: isIP(proxyHost) ? undefined : proxyHost,
          })
        : net.connect({ host: proxyHost, port: proxyPort });

    const cleanupListeners = () => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      socket.destroy();
      reject(err);
    };

    const onAbort = () => fail(proxyError('aborted', '连接已取消'));
    const onError = (err) =>
      fail(
        Object.assign(proxyError('proxy_unreachable', err.message), {
          cause: err,
        }),
      );
    const onClose = () =>
      fail(proxyError('proxy_unreachable', '代理连接提前关闭'));

    const timer = setTimeout(() => {
      fail(proxyError('timeout', '代理连接超时'));
    }, timeoutMs);
    timer.unref?.();

    const onData = (chunk) => {
      headerBuf = Buffer.concat([headerBuf, chunk]);
      if (headerBuf.length > 32 * 1024) {
        fail(proxyError('proxy_error', '代理响应头过大'));
        return;
      }
      const sep = headerBuf.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const headText = headerBuf.subarray(0, sep).toString('latin1');
      const rest = headerBuf.subarray(sep + 4);
      const statusLine = headText.split('\r\n', 1)[0] ?? '';
      const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
      const statusCode = match ? Number(match[1]) : 0;

      if (statusCode === 200) {
        settled = true;
        cleanupListeners();
        resolve({ socket, buffered: rest });
        return;
      }
      if (statusCode === 407) {
        fail(
          Object.assign(proxyError('proxy_auth_required', '代理需要身份验证'), {
            statusCode: 407,
          }),
        );
        return;
      }
      fail(
        Object.assign(
          proxyError(
            'proxy_error',
            `代理拒绝连接 (HTTP ${statusCode || 'unknown'})`,
          ),
          { statusCode },
        ),
      );
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    socket.on('error', onError);
    socket.on('close', onClose);
    socket.on('data', onData);

    const onConnected = () => {
      const lines = [
        `CONNECT ${hostHeader} HTTP/1.1`,
        `Host: ${hostHeader}`,
        'Proxy-Connection: Keep-Alive',
      ];
      if (authHeader) lines.push(`Proxy-Authorization: ${authHeader}`);
      lines.push('', '');
      socket.write(lines.join('\r\n'));
    };

    if (proxyUrl.protocol === 'https:') {
      socket.once('secureConnect', onConnected);
    } else {
      socket.once('connect', onConnected);
    }
  });
}

// ------------------------------------------------------------ loopback router

function stripHopByHop(headers) {
  const out = {};
  const connectionTokens = new Set(
    String(headers.connection ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) continue;
    out[k] = v;
  }
  return out;
}

function createLoopGuardLookup(
  targetPort,
  getSelfPort,
  baseLookup = dns.lookup,
  strict = false,
) {
  return (hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : options;
    baseLookup(hostname, opts, (err, address, family) => {
      if (err) {
        cb(err);
        return;
      }
      const selfPort = getSelfPort();
      if (strict || (selfPort && Number(targetPort) === selfPort)) {
        const list = Array.isArray(address)
          ? address.map((item) => item.address)
          : [address];
        if (
          list.some(
            (addr) =>
              isLoopbackHost(addr) ||
              (strict && (!isIP(addr) || unspecified(addr))),
          )
        ) {
          cb(proxyError('proxy_loop', '目标地址解析到客户端本地分流端口'));
          return;
        }
      }
      cb(null, address, family);
    });
  };
}

/**
 * Start the local loopback routing proxy on 127.0.0.1:<random free port>.
 * All DSH & child processes point HTTP_PROXY/HTTPS_PROXY here so:
 * - System/OS proxy is completely bypassed.
 * - Per-domain routing works transparently for Python, pip, curl, git, Node, etc.
 * - Ordinary config updates apply live. Enforcement changes need a restart.
 * - Upstream proxy credentials never enter child process environments.
 *
 * @param {{ getConfig: () => ReturnType<typeof validateProxyConfig>, connectTimeoutMs?: number, idleTimeoutMs?: number, lookup?: typeof dns.lookup }} options
 */
export async function startLocalProxyServer({
  getConfig,
  connectTimeoutMs = 15_000,
  idleTimeoutMs = 120_000,
  lookup = dns.lookup,
}) {
  let selfPort = 0;
  const activeSockets = new Set();
  const directHttpAgent = createDirectHttpAgent({ keepAlive: false });
  const directHttpsAgent = createDirectHttpsAgent({ keepAlive: false });

  const server = http.createServer((clientReq, clientRes) => {
    try {
      const rawUrl = clientReq.url ?? '';
      let target;
      try {
        if (!rawUrl.startsWith('/') && !/^https?:\/\//i.test(rawUrl))
          throw proxyError('invalidTarget', '仅支持 HTTP 和 HTTPS 目标');
        target = new URL(
          /^https?:\/\//i.test(rawUrl)
            ? rawUrl
            : `http://${clientReq.headers.host ?? ''}${rawUrl}`,
        );
      } catch {
        clientRes.writeHead(400, { 'content-type': 'text/plain' });
        clientRes.end('Bad Request');
        return;
      }

      const targetHost = bareHost(target.hostname);
      const targetPort = target.port
        ? Number(target.port)
        : target.protocol === 'https:'
          ? 443
          : 80;

      let decision, strict;
      try {
        const config = getConfig();
        strict = config.mode === 'strict';
        decision = resolveProxy(targetHost, targetPort, config, {
          selfPort,
          protocol: target.protocol,
        });
      } catch (err) {
        clientRes.writeHead(502, { 'content-type': 'text/plain' });
        clientRes.end(
          err?.code === 'proxy_loop' ? 'Proxy Loop Detected' : 'Bad Gateway',
        );
        return;
      }

      const headers = stripHopByHop(clientReq.headers);
      let upstreamReq;

      if (decision.action === 'direct') {
        const mod = target.protocol === 'https:' ? https : http;
        upstreamReq = mod.request({
          hostname: targetHost,
          port: targetPort,
          method: clientReq.method,
          path: `${target.pathname}${target.search}`,
          headers: { ...headers, host: target.host },
          lookup: createLoopGuardLookup(
            targetPort,
            () => selfPort,
            lookup,
            strict,
          ),
          agent:
            target.protocol === 'https:' ? directHttpsAgent : directHttpAgent,
          timeout: idleTimeoutMs,
        });
      } else {
        const proxyUrl = new URL(decision.proxy);
        const proxyHost = bareHost(proxyUrl.hostname);
        const proxyPort = proxyUrl.port
          ? Number(proxyUrl.port)
          : proxyUrl.protocol === 'https:'
            ? 443
            : 80;
        const authHeader = buildProxyAuthHeader(proxyUrl);
        const mod = proxyUrl.protocol === 'https:' ? https : http;
        upstreamReq = mod.request({
          hostname: proxyHost,
          port: proxyPort,
          method: clientReq.method,
          path: target.href,
          headers: {
            ...headers,
            host: target.host,
            ...(authHeader ? { 'proxy-authorization': authHeader } : {}),
          },
          agent:
            proxyUrl.protocol === 'https:' ? directHttpsAgent : directHttpAgent,
          timeout: idleTimeoutMs,
        });
      }

      let upstreamResRef = null;
      const cancelUpstream = () => {
        if (!upstreamReq.destroyed) upstreamReq.destroy();
        if (upstreamResRef && !upstreamResRef.destroyed) {
          upstreamResRef.destroy();
        }
      };

      upstreamReq.on('response', (upstreamRes) => {
        upstreamResRef = upstreamRes;
        upstreamRes.on('error', () => {
          if (!clientRes.destroyed) clientRes.destroy();
        });
        clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(clientRes);
      });
      upstreamReq.on('timeout', () => {
        upstreamReq.destroy(proxyError('timeout', 'Gateway Timeout'));
      });
      upstreamReq.on('error', () => {
        if (!clientRes.headersSent && !clientRes.destroyed) {
          clientRes.writeHead(502, { 'content-type': 'text/plain' });
          clientRes.end('Bad Gateway');
        } else if (!clientRes.destroyed) {
          clientRes.destroy();
        }
      });
      clientReq.on('aborted', cancelUpstream);
      clientReq.on('error', cancelUpstream);
      clientRes.on('close', () => {
        if (!clientRes.writableEnded) cancelUpstream();
      });
      clientReq.pipe(upstreamReq);
    } catch {
      if (!clientRes.headersSent && !clientRes.destroyed) {
        clientRes.writeHead(502, { 'content-type': 'text/plain' });
        clientRes.end('Bad Gateway');
      } else if (!clientRes.destroyed) {
        clientRes.destroy();
      }
    }
  });

  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.once('close', () => activeSockets.delete(socket));
  });
  server.on('connect', (req, clientSocket, head) => {
    clientSocket.setTimeout(idleTimeoutMs, () => clientSocket.destroy());

    try {
      const authority = req.url ?? '';
      let targetHost = '';
      let targetPort = 443;
      const ipv6Match = authority.match(/^\[([^\]]+)\]:(\d+)$/);
      if (ipv6Match) {
        targetHost = ipv6Match[1];
        targetPort = Number(ipv6Match[2]);
      } else {
        const idx = authority.lastIndexOf(':');
        if (idx > 0) {
          targetHost = authority.slice(0, idx);
          targetPort = Number(authority.slice(idx + 1));
        }
      }
      targetHost = bareHost(targetHost);
      if (
        !targetHost ||
        !Number.isInteger(targetPort) ||
        targetPort < 1 ||
        targetPort > 65535
      ) {
        clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }

      let decision, strict;
      try {
        const config = getConfig();
        strict = config.mode === 'strict';
        decision = resolveProxy(targetHost, targetPort, config, {
          selfPort,
          protocol: 'https:',
        });
      } catch {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        return;
      }

      const wireTunnel = (upstreamSocket, buffered = Buffer.alloc(0)) => {
        activeSockets.add(upstreamSocket);
        upstreamSocket.once('close', () =>
          activeSockets.delete(upstreamSocket),
        );
        upstreamSocket.setTimeout(idleTimeoutMs, () =>
          upstreamSocket.destroy(),
        );

        if (clientSocket.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (buffered.length > 0) clientSocket.write(buffered);
        if (head && head.length > 0) upstreamSocket.write(head);

        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);

        const teardown = () => {
          if (!clientSocket.destroyed) clientSocket.destroy();
          if (!upstreamSocket.destroyed) upstreamSocket.destroy();
        };
        clientSocket.on('error', teardown);
        upstreamSocket.on('error', teardown);
        clientSocket.once('close', teardown);
        upstreamSocket.once('close', teardown);
      };

      if (decision.action === 'direct') {
        const upstream = net.connect({
          host: targetHost,
          port: targetPort,
          lookup: createLoopGuardLookup(
            targetPort,
            () => selfPort,
            lookup,
            strict,
          ),
        });
        const timer = setTimeout(() => {
          upstream.destroy(proxyError('timeout', 'connect timeout'));
        }, connectTimeoutMs);
        timer.unref?.();

        const onClientClose = () => {
          globalThis.clearTimeout(timer);
          upstream.destroy();
        };
        clientSocket.once('close', onClientClose);

        upstream.once('connect', () => {
          globalThis.clearTimeout(timer);
          clientSocket.removeListener('close', onClientClose);
          wireTunnel(upstream);
        });
        upstream.once('error', () => {
          globalThis.clearTimeout(timer);
          clientSocket.removeListener('close', onClientClose);
          if (!clientSocket.destroyed) {
            clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          }
        });
        return;
      }

      const handshakeAbort = new globalThis.AbortController();
      const onClientCloseBeforeReady = () => handshakeAbort.abort();
      clientSocket.once('close', onClientCloseBeforeReady);

      connectViaHttpProxy(decision.proxy, targetHost, targetPort, {
        timeoutMs: connectTimeoutMs,
        signal: handshakeAbort.signal,
      })
        .then(({ socket, buffered }) => {
          clientSocket.removeListener('close', onClientCloseBeforeReady);
          wireTunnel(socket, buffered);
        })
        .catch((err) => {
          clientSocket.removeListener('close', onClientCloseBeforeReady);
          if (!clientSocket.destroyed) {
            const code = err?.statusCode === 407 ? 407 : 502;
            const text =
              code === 407 ? 'Proxy Authentication Required' : 'Bad Gateway';
            clientSocket.end(`HTTP/1.1 ${code} ${text}\r\n\r\n`);
          }
        });
    } catch {
      if (!clientSocket.destroyed) {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const addr = server.address();
      selfPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve(undefined);
    });
  });

  const url = `http://127.0.0.1:${selfPort}`;
  return {
    port: selfPort,
    url,
    acceptSocket(socket) {
      if (!server.listening) socket.destroy();
      else server.emit('connection', socket);
    },
    env() {
      const noProxy = BUILTIN_LOOPBACK_NO_PROXY.join(',');
      return {
        HTTP_PROXY: url,
        HTTPS_PROXY: url,
        http_proxy: url,
        https_proxy: url,
        NO_PROXY: noProxy,
        no_proxy: noProxy,
        // Enable Node 24+ native fetch/http/https to route through our loopback router.
        NODE_USE_ENV_PROXY: '1',
      };
    },
    async close() {
      for (const s of activeSockets) s.destroy();
      activeSockets.clear();
      directHttpAgent.destroy();
      directHttpsAgent.destroy();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}

// ------------------------------------------------------------ controlled fetch & WS agent

/**
 * Create an HTTP/HTTPS Agent that tunnels through an upstream HTTP/HTTPS proxy.
 * Suitable for both `node:http`/`node:https` and `ws` (`new WebSocket(url, { agent })`).
 *
 * @param {string} proxyUrlStr
 * @param {{ isTls: boolean, tlsOptions?: tls.ConnectionOptions, timeoutMs?: number }} options
 */
export function createProxyTunnelAgent(
  proxyUrlStr,
  { isTls, tlsOptions = {}, timeoutMs = 15_000 },
) {
  const Base = isTls ? https.Agent : http.Agent;
  class ProxyTunnelAgent extends Base {
    createConnection(options, callback) {
      const targetHost = bareHost(options.host ?? options.hostname);
      const targetPort = Number(options.port ?? (isTls ? 443 : 80));
      connectViaHttpProxy(proxyUrlStr, targetHost, targetPort, { timeoutMs })
        .then(({ socket, buffered }) => {
          if (buffered.length > 0) socket.unshift(buffered);
          if (!isTls) {
            callback(null, socket);
            return;
          }
          const servername =
            options.servername ?? (isIP(targetHost) ? undefined : targetHost);
          const tlsSocket = tls.connect({
            ...tlsOptions,
            socket,
            host: targetHost,
            ...(servername ? { servername } : {}),
            ...(options.ca !== undefined ? { ca: options.ca } : {}),
            ...(options.rejectUnauthorized !== undefined
              ? { rejectUnauthorized: options.rejectUnauthorized }
              : {}),
          });
          callback(null, tlsSocket);
        })
        .catch((err) => callback(err));
    }
  }
  return new ProxyTunnelAgent({ keepAlive: false, proxyEnv: {} });
}

/**
 * Create a WebSocket Agent for `ws` based on dynamic proxy configuration.
 * Always returns an explicit proxy-isolated Agent (direct uses `proxyEnv: {}`
 * so Node 24+ never falls back to inherited host proxy env vars).
 *
 * @param {string} urlStr
 * @param {() => ReturnType<typeof validateProxyConfig>} getConfig
 * @param {{ ca?: any, rejectUnauthorized?: boolean, timeoutMs?: number }} [tlsOpts]
 */
export function resolveWsProxyAgent(urlStr, getConfig, tlsOpts = {}) {
  const parsed = new URL(urlStr);
  if (!['ws:', 'wss:', 'http:', 'https:'].includes(parsed.protocol))
    throw proxyError('invalidTarget', '无效的 WebSocket 协议');
  const isTls = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
  const port = parsed.port ? Number(parsed.port) : isTls ? 443 : 80;
  const config = getConfig();
  const decision = resolveProxy(bareHost(parsed.hostname), port, config, {
    protocol: parsed.protocol,
  });
  if (decision.action === 'direct') {
    const lookup =
      config.mode === 'strict'
        ? createLoopGuardLookup(port, () => 0, dns.lookup, true)
        : undefined;
    return isTls
      ? createDirectHttpsAgent({
          lookup,
          keepAlive: false,
          ...(tlsOpts.ca !== undefined ? { ca: tlsOpts.ca } : {}),
          ...(tlsOpts.rejectUnauthorized !== undefined
            ? { rejectUnauthorized: tlsOpts.rejectUnauthorized }
            : {}),
        })
      : createDirectHttpAgent({ keepAlive: false, lookup });
  }
  return createProxyTunnelAgent(decision.proxy, {
    isTls,
    tlsOptions: {
      ...(tlsOpts.ca !== undefined ? { ca: tlsOpts.ca } : {}),
      ...(tlsOpts.rejectUnauthorized !== undefined
        ? { rejectUnauthorized: tlsOpts.rejectUnauthorized }
        : {}),
    },
    timeoutMs: tlsOpts.timeoutMs,
  });
}

async function bodyToPayload(body) {
  if (body === undefined || body === null) {
    return { buffer: null, contentType: null };
  }
  if (
    (typeof globalThis.FormData !== 'undefined' &&
      body instanceof globalThis.FormData) ||
    (typeof globalThis.Blob !== 'undefined' && body instanceof globalThis.Blob)
  ) {
    const encoded = new globalThis.Response(body);
    const contentType = encoded.headers.get('content-type');
    const buffer = Buffer.from(await encoded.arrayBuffer());
    return { buffer, contentType };
  }
  if (typeof body === 'string') {
    return { buffer: Buffer.from(body, 'utf8'), contentType: null };
  }
  if (Buffer.isBuffer(body)) {
    return { buffer: body, contentType: null };
  }
  if (body instanceof Uint8Array) {
    return {
      buffer: Buffer.from(body.buffer, body.byteOffset, body.byteLength),
      contentType: null,
    };
  }
  if (body instanceof ArrayBuffer) {
    return { buffer: Buffer.from(body), contentType: null };
  }
  if (
    typeof globalThis.URLSearchParams !== 'undefined' &&
    body instanceof globalThis.URLSearchParams
  ) {
    return {
      buffer: Buffer.from(body.toString(), 'utf8'),
      contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
    };
  }
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }
    return { buffer: Buffer.concat(chunks), contentType: null };
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return { buffer: Buffer.concat(chunks), contentType: null };
  }
  return { buffer: Buffer.from(String(body), 'utf8'), contentType: null };
}

function normalizeHeaders(headersInit) {
  const out = {};
  if (!headersInit) return out;
  if (typeof headersInit.forEach === 'function') {
    headersInit.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) out[k] = v;
    return out;
  }
  for (const [k, v] of Object.entries(headersInit)) {
    if (v !== undefined) out[k] = String(v);
  }
  return out;
}

/**
 * Create a Fetch-compatible function that strictly obeys Auriga proxy rules
 * and NEVER uses OS/environment proxy settings.
 *
 * @param {() => ReturnType<typeof validateProxyConfig>} getConfig
 * @param {tls.ConnectionOptions} [tlsOptions]
 * @param {{origin:string,ca:string[]}} [siteTrust]
 * @returns {typeof globalThis.fetch}
 */
export function createControlledFetch(getConfig, tlsOptions = {}, siteTrust) {
  const directHttpAgent = createDirectHttpAgent({ keepAlive: true });
  const strictTls = { ...tlsOptions, rejectUnauthorized: true };
  const directHttpsAgent = createDirectHttpsAgent({
    keepAlive: true,
    ...strictTls,
  });
  const siteHttpsAgent =
    siteTrust &&
    createDirectHttpsAgent({
      keepAlive: true,
      ...strictTls,
      ca: siteTrust.ca,
    });

  return async function controlledFetch(input, init = {}) {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const url = new URL(urlStr);
    if (!['http:', 'https:'].includes(url.protocol))
      throw proxyError('invalidTarget', '仅支持 HTTP 和 HTTPS 目标');
    const siteCa = siteCaFor(url, siteTrust);
    const targetHost = bareHost(url.hostname);
    const isHttps = url.protocol === 'https:';
    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const method = (
      init.method ??
      (typeof input === 'object' && 'method' in input ? input.method : 'GET')
    ).toUpperCase();
    const headers = normalizeHeaders(init.headers);
    const signal = init.signal;
    const { buffer: bodyBuf, contentType } = await bodyToPayload(init.body);
    if (
      contentType &&
      !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
    ) {
      headers['content-type'] = contentType;
    }
    if (
      bodyBuf &&
      !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')
    ) {
      headers['content-length'] = String(bodyBuf.length);
    }

    const config = getConfig();
    const decision = resolveProxy(targetHost, port, config, {
      protocol: url.protocol,
    });

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(
          signal.reason ??
            Object.assign(new Error('The operation was aborted'), {
              name: 'AbortError',
            }),
        );
        return;
      }

      let req;
      try {
        if (decision.action === 'direct') {
          const mod = isHttps ? https : http;
          req = mod.request({
            hostname: targetHost,
            port,
            method,
            path: `${url.pathname}${url.search}`,
            headers,
            ...(config.mode === 'strict'
              ? {
                  lookup: createLoopGuardLookup(
                    port,
                    () => 0,
                    dns.lookup,
                    true,
                  ),
                }
              : {}),
            agent: isHttps
              ? siteCa
                ? siteHttpsAgent
                : directHttpsAgent
              : directHttpAgent,
          });
        } else if (isHttps) {
          const agent = createProxyTunnelAgent(decision.proxy, {
            isTls: true,
            tlsOptions: siteCa ? { ...strictTls, ca: siteCa } : strictTls,
          });
          req = https.request({
            hostname: targetHost,
            port,
            method,
            path: `${url.pathname}${url.search}`,
            headers,
            agent,
          });
        } else {
          const proxyUrl = new URL(decision.proxy);
          const proxyHost = bareHost(proxyUrl.hostname);
          const proxyPort = proxyUrl.port
            ? Number(proxyUrl.port)
            : proxyUrl.protocol === 'https:'
              ? 443
              : 80;
          const authHeader = buildProxyAuthHeader(proxyUrl);
          const mod = proxyUrl.protocol === 'https:' ? https : http;
          req = mod.request({
            hostname: proxyHost,
            port: proxyPort,
            method,
            path: url.href,
            headers: {
              ...headers,
              host: url.host,
              ...(authHeader ? { 'proxy-authorization': authHeader } : {}),
            },
            agent:
              proxyUrl.protocol === 'https:'
                ? directHttpsAgent
                : directHttpAgent,
          });
        }
      } catch (err) {
        reject(err);
        return;
      }

      let settled = false;
      let activeRes = null;

      const onAbort = () => {
        const err =
          signal.reason ??
          Object.assign(new Error('The operation was aborted'), {
            name: 'AbortError',
          });
        if (activeRes && !activeRes.destroyed) activeRes.destroy(err);
        if (!req.destroyed) req.destroy(err);
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      req.once('error', (err) => {
        if (!activeRes) signal?.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      req.once('response', (res) => {
        activeRes = res;
        const status = res.statusCode ?? 502;
        const cleanupAbort = () =>
          signal?.removeEventListener('abort', onAbort);

        // Honor redirect: 'error' (used by shell-auth & updater).
        if (
          init.redirect === 'error' &&
          status >= 300 &&
          status < 400 &&
          res.headers.location
        ) {
          cleanupAbort();
          res.resume();
          if (!settled) {
            settled = true;
            reject(new TypeError('Failed to fetch: unexpected redirect'));
          }
          return;
        }

        const respHeaders = new globalThis.Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) respHeaders.append(k, item);
          } else {
            respHeaders.set(k, v);
          }
        }

        const nullBody =
          status === 204 ||
          status === 205 ||
          status === 304 ||
          method === 'HEAD';
        if (nullBody) {
          cleanupAbort();
          res.resume();
        } else {
          // Keep abort signal active throughout body consumption!
          res.once('end', cleanupAbort);
          res.once('close', cleanupAbort);
          res.once('error', cleanupAbort);
        }

        const stream = nullBody ? null : Readable.toWeb(res);
        const response = new globalThis.Response(stream, {
          status,
          statusText: res.statusMessage ?? '',
          headers: respHeaders,
        });
        if (!settled) {
          settled = true;
          resolve(response);
        }
      });

      if (bodyBuf) req.end(bodyBuf);
      else req.end();
    });
  };
}

/**
 * Probe connectivity to a target URL through the active proxy configuration.
 * Returns matched rule, redacted proxy, reachability, latency or fixed error reason.
 *
 * @param {string} targetInput
 * @param {() => ReturnType<typeof validateProxyConfig>} getConfig
 * @param {{ timeoutMs?: number }} [options]
 */
export async function testProxyTarget(
  targetInput,
  getConfig,
  { timeoutMs = 8_000, fetchImpl } = {},
) {
  if (
    typeof targetInput !== 'string' ||
    !targetInput.trim() ||
    targetInput.length > 2048
  ) {
    throw proxyError('invalidTarget', '请输入有效的测试域名或 URL');
  }
  const trimmed = targetInput.trim();
  // Preserve bare host:port, but never reinterpret a URL scheme as a host.
  if (
    !/^https?:\/\//i.test(trimmed) &&
    (/^[a-z][a-z0-9+.-]*:(?![0-9]+(?:[/?#]|$))/i.test(trimmed) ||
      trimmed.startsWith('/'))
  )
    throw proxyError('invalidTarget', '仅支持测试 HTTP/HTTPS 目标');
  let url;
  try {
    url = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    throw proxyError('invalidTarget', '测试目标格式无效');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) {
    throw proxyError('invalidTarget', '仅支持测试 HTTP/HTTPS 目标');
  }
  const port = url.port
    ? Number(url.port)
    : url.protocol === 'https:'
      ? 443
      : 80;
  const config = getConfig();
  const decision = resolveProxy(bareHost(url.hostname), port, config, {
    protocol: url.protocol,
  });
  const redactedProxy = decision.proxy
    ? maskProxyUrl(decision.proxy).display
    : '';

  const startedAt = Date.now();
  const controller = new globalThis.AbortController();
  const timer = setTimeout(
    () => controller.abort(proxyError('timeout', '连接超时')),
    timeoutMs,
  );
  timer.unref?.();

  try {
    const fetcher =
      typeof fetchImpl === 'function'
        ? fetchImpl
        : createControlledFetch(() => config);
    const response = await fetcher(url.href, {
      method: 'HEAD',
      redirect: 'manual',
      signal: controller.signal,
    });
    await response.body?.cancel().catch(() => {});
    const authRequired = decision.action === 'proxy' && response.status === 407;
    // An isolated HTTP probe reaches the local router even when its upstream
    // connection fails. A gateway error is not a successful destination probe.
    if (
      authRequired ||
      (config.mode === 'strict' && [502, 504].includes(response.status))
    ) {
      return {
        url: url.href,
        action: decision.action,
        proxy: redactedProxy,
        matchedBy: decision.matchedBy,
        reachable: false,
        status: response.status,
        reason: authRequired ? 'proxy_auth_required' : 'network',
        latencyMs: Date.now() - startedAt,
      };
    }
    return {
      url: url.href,
      action: decision.action,
      proxy: redactedProxy,
      matchedBy: decision.matchedBy,
      reachable: true,
      status: response.status,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    const { reason, errorCode } = classifyProxyProbeError(err);
    return {
      url: url.href,
      action: decision.action,
      proxy: redactedProxy,
      matchedBy: decision.matchedBy,
      reachable: false,
      reason,
      ...(errorCode ? { errorCode } : {}),
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

// Both values come from the same canonicalizing validator. Include every
// ordered rule and its unredacted upstream, not just the default proxy.
function samePolicy(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Pin a strict session's egress until the isolated worker and its tunnels
 * have exited. An edited configuration can never turn this relay into a
 * direct connector. Ordinary proxy edits continue to apply immediately. */
export function sessionProxyConfig(store, relay) {
  const initial = store.get().config;
  if (relay !== undefined) {
    if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(relay))
      throw strictProxyFailure();
    const viaRelay = validateProxyConfig({
      mode: 'strict',
      globalProxy: relay,
    });
    return () => viaRelay;
  }
  if (initial.mode !== 'strict') return () => store.get().config;
  return () => {
    const current = store.get().config;
    if (!samePolicy(current, initial)) throw strictProxyFailure();
    return initial;
  };
}

/**
 * Shell-owned proxy runtime factory loaded by DSH plugin (analogous to update.mjs).
 * @param {{ dataHome: string, defaultsFile?: string | null }} options
 */
export function createProxyRuntime({ dataHome, defaultsFile = null, root }) {
  const store = createProxyConfigStore({ dataHome, defaultsFile });
  const siteTrust =
    root && defaultsFile
      ? boundSiteTrust(root, dirname(dirname(defaultsFile)))
      : undefined;
  const relay = root ? process.env.AURIGA_DESKTOP_STRICT_PROXY : undefined;
  const active = relay !== undefined;
  const getConfig = sessionProxyConfig(store, relay);
  const initial = store.get().config;
  const snapshot = () => {
    const state = store.snapshot();
    return {
      ...state,
      strictPlatformSupported: process.platform === 'linux',
      strictActive: active,
      restartRequired:
        (state.mode === 'strict') !== active ||
        (active && !samePolicy(store.get().config, initial)),
    };
  };
  const createFetch = () => createControlledFetch(getConfig, {}, siteTrust);
  return {
    snapshot,
    save(input) {
      if (input?.mode === 'strict' && !active) {
        validateProxyConfig(input, store.get().config);
        if (!root || !defaultsFile)
          throw proxyError('strictProxyUnavailable', '系统隔离不可用');
        return import('./strict-guard.mjs').then(
          async ({ checkStrictSupport }) => {
            await checkStrictSupport(dirname(dirname(defaultsFile)));
            store.save(input);
            return snapshot();
          },
        );
      }
      store.save(input);
      return snapshot();
    },
    reset() {
      store.reset();
      return snapshot();
    },
    test(targetUrl) {
      if (snapshot().restartRequired)
        throw proxyError('strictProxyRestart', '请重启后测试');
      return testProxyTarget(targetUrl, () => store.get().config, {
        fetchImpl: createFetch(),
      });
    },
    getConfig,
    createFetch,
  };
}
