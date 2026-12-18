import { get } from 'node:http';

// An unsigned request must reach the native login barrier, never the owner UI.
const request = get(
  {
    socketPath: '/run/auriga/cloud/entry.sock',
    headers: { host: '127.0.0.1:7860' },
    path: '/',
    signal: AbortSignal.timeout(3000),
  },
  (response) => {
    response.resume();
    process.exitCode = response.statusCode === 401 ? 0 : 1;
  },
);
request.on('error', () => {
  process.exitCode = 1;
});
