/** Strict SemVer 2.0 precedence; numeric components need not fit a JS Number.
 * @param {unknown} value */
function parse(value) {
  if (typeof value !== 'string' || value.length > 256) return;
  const match =
    /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      value,
    );
  if (!match || match[0] !== value) return;
  const pre = match[4]?.split('.');
  if (pre?.some((part) => /^0[0-9]+$/.test(part))) return;
  return { core: match.slice(1, 4), pre };
}

/** @param {unknown} value @returns {value is string} */
export function validPluginVersion(value) {
  return parse(value) !== undefined;
}

/** @param {unknown} value @returns {value is string} */
export function validOverwriteSourceId(value) {
  return (
    typeof value === 'string' &&
    value.length === 64 &&
    /^[0-9a-f]+$/.test(value)
  );
}

/** @param {string} a @param {string} b */
const numberOrder = (a, b) =>
  a.length - b.length || (a > b ? 1 : a < b ? -1 : 0);

/** @param {unknown} target @param {unknown} installed */
export function higherPluginVersion(target, installed) {
  const a = parse(target),
    b = parse(installed);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    const order = numberOrder(a.core[i], b.core[i]);
    if (order) return order > 0;
  }
  if (!a.pre || !b.pre) return !a.pre && !!b.pre;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i],
      y = b.pre[i];
    if (x === y) continue;
    const nx = /^[0-9]+$/.test(x),
      ny = /^[0-9]+$/.test(y);
    return nx && ny ? numberOrder(x, y) > 0 : nx !== ny ? ny : x > y;
  }
  return a.pre.length > b.pre.length;
}

/** @param {unknown} name @returns {name is string} */
export function marketPluginName(name) {
  return (
    typeof name === 'string' &&
    name !== 'auriga-dsh' &&
    !name.startsWith('@deepseek-ai/') &&
    name.length <= 214 &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) &&
    name.trim() === name
  );
}
