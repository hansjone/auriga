import assert from 'node:assert/strict';

// The shipped Web bundle mounts authentication-token after Connection.
// The plugin owns both the launch URL and the token-to-cookie exchange.
export async function installToken(ctx, load) {
  await ctx.plugin(await load('dsh-host-authentication-token'), {});
}

export function nativeEntry(ctx, base) {
  const entries = [];
  ctx.emit('webserver/entry-url', base + '/', entries);
  const open = entries.find((item) => item.open);
  assert.ok(open, 'missing DSH token entry URL');
  assert.equal(new URL(open.url).origin, base);
  return open.url;
}
