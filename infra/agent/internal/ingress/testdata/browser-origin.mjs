// Serial integration probe for the real 0.3 public HTTP carrier. Only the
// application body is a fixture. The caller signs and forwards via Go ingress.
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lifetime, verifyToken } from '../../../../../clients/dsh-plugin/src/shared/protocol.js';

const [, , root, x] = process.argv;
const require = createRequire(resolve(root, 'package.json'));
const load = (name) =>
  import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href);
const [{ Context }, { default: WebServer }, Connection] = await Promise.all([
  load('cordis'), load('dsh-host-webserver'), load('dsh-client-connection'),
]);
const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
const ctx = new Context();
try {
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
  await ctx.plugin(Connection, { trustedHosts: [] });
  const origin = ctx.webServer.getOrigin();
  for (const path of ['/', '/index.html', '/assets/native.js', '/auriga/shared/messages',
    '/auriga/shared/browser/rpc', '/auriga/shared/browser/stream',
    '/auriga/dedicated/browser/rpc', '/auriga/dedicated/browser/stream']) {
    ctx.webServer.register({
      kind: 'exact', path, auth: 'anonymous',
      async handler(req, res) {
        try {
          const identity = verifyToken(req.headers['auriga-identity'], 'Identity', new Map([['test', key]]));
          lifetime(identity, Math.floor(Date.now() / 1000), 60);
          assert.equal(identity.canonicalPath, path);
          assert.equal(identity.method, req.method);
          assert.equal(req.headers.origin, path === '/' ? undefined : origin);
          assert.equal(req.headers.cookie, undefined);
          assert.equal(req.headers.authorization, undefined);
          if (req.method === 'POST') {
            let body = '';
            for await (const chunk of req) body += chunk;
            assert.equal(body, '{"fixture":true}');
          }
          res.writeHead(204);
        } catch (error) {
          console.error(error.message);
          res.writeHead(400);
        }
        res.end();
      },
    });
  }
  // The native source fence must reject foreign markers before our fixture
  // sees the unsigned request (which would otherwise return 400).
  for (const headers of [{ origin: 'https://foreign.example.test' }, { 'sec-fetch-site': 'cross-site' }]) {
    const response = await fetch(origin + '/assets/native.js', { headers });
    assert.equal(response.status, 403);
    await response.body?.cancel();
  }
  console.log('AURIGA_TEST_ORIGIN ' + origin);
  for await (const _ of process.stdin) { /* wait for Go to close stdin */ }
} finally {
  await ctx.fiber.dispose();
}
