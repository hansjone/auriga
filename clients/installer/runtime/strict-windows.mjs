// Production is fail-closed even if a preview driver is installed. The V2
// prototype has not demonstrated uninterrupted enforcement during a BFE
// transition or coverage of DNS requests submitted via shared services.
// Only the separate, source-tree VM harness can exercise that candidate.
export function probeWindowsGuard() {
  return false;
}

export function prepareWindowsGuard() {
  throw Object.assign(new Error('desktop.strict_proxy_unavailable'), {
    code: 'desktop.strict_proxy_unavailable',
  });
}
