import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { pipeline } from 'node:stream';

const keyRef = 'AURIGA_CLOUD_MODEL_KEY';
const limit = 32 * 1024 * 1024;

// Native pi-ai speaks HTTP. Only a process-lifetime loopback capability ever
// reaches its credential resolver. Edge holds the real model ticket.
export async function modelRelay(socketPath) {
  const key = randomBytes(32).toString('hex');
  const server = createServer(
    { requestTimeout: 30000, headersTimeout: 10000 },
    (req, res) => {
      const reject = (status) => {
        if (res.headersSent) return res.destroy();
        res.writeHead(status, { connection: 'close' });
        res.end();
      };
      if (
        req.headers.host !== '127.0.0.1:' + server.address()?.port ||
        req.headers.origin ||
        req.headers.cookie ||
        req.headers.upgrade ||
        req.headersDistinct.authorization?.length !== 1 ||
        req.headers.authorization !== 'Bearer ' + key
      )
        return reject(403);
      const chat =
        req.method === 'POST' && req.url === '/ai/v1/chat/completions';
      const list = req.method === 'GET' && req.url === '/ai/v1/models';
      if (!chat && !list) return reject(404);
      const length = Number(req.headers['content-length'] ?? 0);
      if (
        req.headers['transfer-encoding'] ||
        !Number.isSafeInteger(length) ||
        (list && length !== 0) ||
        (chat &&
          (length <= 0 ||
            length > limit ||
            req.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
              'application/json'))
      )
        return reject(400);
      const upstream = request(
        {
          socketPath,
          method: req.method,
          path: req.url,
          agent: false,
          headers: {
            host: 'localhost',
            connection: 'close',
            ...(chat
              ? { 'content-length': length, 'content-type': 'application/json' }
              : {}),
          },
        },
        (reply) => {
          if (reply.statusCode >= 300 && reply.statusCode < 400) {
            reply.destroy();
            return reject(502);
          }
          const mime = reply.headers['content-type']
            ?.split(';')[0]
            .trim()
            .toLowerCase();
          res.writeHead(reply.statusCode, {
            connection: 'close',
            'cache-control': 'no-store',
            'content-type':
              mime === 'text/event-stream' ? mime : 'application/json',
          });
          pipeline(reply, res, () => {});
        },
      );
      upstream.on('error', () => reject(502));
      res.once('close', () => upstream.destroy());
      req.once('error', () => upstream.destroy());
      req.pipe(upstream);
    },
  );
  server.maxConnections = 16;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.unref();
  return {
    key,
    port: server.address().port,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

// A saved providers dictionary shadows bundle defaults. Mutate only the
// product row, using the same public settings CAS as Desktop.
export async function ensureModel(settings, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid model port');
  const baseURL = 'http://127.0.0.1:' + port + '/ai/v1';
  for (let i = 0; i < 3; i++) {
    const row = (await settings.describe({ redactSecrets: true })).find(
      (x) => x.ns === 'llm-pi-ai',
    );
    if (!Number.isInteger(row?.revision)) break;
    const current = row.value?.providers?.auriga;
    const models = Array.isArray(current?.models) ? [...current.models] : [];
    if (!models.some((m) => m.id === 'auriga'))
      models.unshift({ id: 'auriga' });
    const value = {
      displayName: current?.displayName || 'Auriga',
      api: 'openai-completions',
      baseURL,
      apiKeyEnv: keyRef,
      models,
    };
    try {
      await settings.mutate(
        'llm-pi-ai',
        [{ op: 'set', path: ['providers', 'auriga'], value }],
        row.revision,
      );
      return;
    } catch (error) {
      if (error?.name !== 'SettingsConflictError') break;
    }
  }
  throw new Error('Cloud model configuration unavailable');
}
