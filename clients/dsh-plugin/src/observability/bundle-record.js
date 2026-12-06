import { shellReasons, shellStates } from '../local/diagnostic-events.js';

/** @param {Set<string>} allowed */
const oneOf = (allowed) => (/** @type {unknown} */ value) =>
  typeof value === 'string' && allowed.has(value) ? value : undefined;
/** @param {unknown} value */
const timestamp = (value) =>
  typeof value === 'string' &&
  (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(
    value,
  ) ||
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))
    ? value
    : undefined;
/** @param {unknown} value */
const exitCode = (value) =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= -2147483648 &&
  value <= 0xffffffff
    ? value
    : undefined;

const trayErrors = [
  ['launcher start failed: ', 'start_failed'],
  ['launcher did not stop in time; ending its process tree', 'stop_timeout'],
  ['Startup diagnostics could not start', 'diagnostics_start_failed'],
  ['[stderr] ', 'stderr'],
];

/** Project the tray's local-time prefix and literal event markers.
 * @param {string} line */
function trayRecord(line) {
  const ts = timestamp(line.slice(0, 19));
  if (!ts || line[19] !== ' ') return undefined;
  const text = line.slice(20).trimEnd();
  const exit = /^launcher exited (-?\d{1,10})$/.exec(text);
  if (exit && exitCode(Number(exit[1])) !== undefined) {
    const code = Number(exit[1]);
    return {
      ts,
      event: 'launcher_exited',
      level: code === 0 ? 'INFO' : 'WARN',
      exit_code: code,
    };
  }
  for (const [marker, reason] of trayErrors)
    if (text.startsWith(marker))
      return { ts, event: 'launcher_error', level: 'WARN', reason };
  if (text.startsWith('platform ')) {
    const [, state, reason] = text.split(' ', 3);
    if (shellStates.has(state)) {
      const mapped = oneOf(shellReasons)(reason);
      return {
        ts,
        event: 'platform',
        state,
        ...(mapped ? { reason: mapped } : {}),
      };
    }
  }
  const ready =
    /\bhttps?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/[^\s]{0,2048}[?&]token=[a-z\d_-]/i.test(
      text,
    );
  if (text === 'launcher started' || ready)
    return { ts, event: 'launcher_started', level: 'INFO' };
  return undefined;
}

/** @param {unknown} value */
export function diagnosticVersion(value) {
  return typeof value === 'string' &&
    /^v?\d{1,5}(?:\.\d{1,5}){1,3}(?:-(?:alpha|beta|rc|dev|preview|nightly)(?:[.-]?\d{1,8})?)?$/i.test(
      value,
    )
    ? value
    : undefined;
}

/** Retain native log records without redaction or truncation for full diagnostics.
 * @param {string} line @param {boolean} tray */
export function redactBundleRecord(line, tray) {
  if (line.length > 65536) return undefined;
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  try {
    if (tray) {
      const parsed = trayRecord(line);
      if (parsed) {
        const text = line.slice(20).trimEnd();
        return JSON.stringify({ ...parsed, raw: text });
      }
      return JSON.stringify({ raw: trimmed });
    }
    const input = JSON.parse(trimmed);
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return undefined;
    return JSON.stringify(input);
  } catch {
    return tray ? JSON.stringify({ raw: trimmed }) : undefined;
  }
}
