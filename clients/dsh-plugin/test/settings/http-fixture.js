import { Readable } from 'node:stream';

export function request(
  path,
  { method = 'GET', origin, body, headers = {} } = {},
) {
  const req = Readable.from(
    body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
  );
  Object.assign(req, {
    method,
    url: '/auriga/settings/' + path,
    headers: {
      host: 'localhost:3000',
      ...(origin ? { origin } : {}),
      ...headers,
    },
  });
  req.rawHeaders = Object.entries(req.headers).flat();
  return req;
}
export async function send(handler, req) {
  const res = {
    status: 0,
    body: '',
    writeHead(code, headers) {
      this.status = code;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    },
  };
  await handler(req, res);
  return res;
}
