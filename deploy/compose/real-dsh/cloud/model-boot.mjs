import { isMainThread } from 'node:worker_threads';
import { modelRelay } from './model.mjs';

// Run before DSH captures its launch environment. Do not pass the ephemeral
// capability on the command line or write it to the profile.
if (isMainThread) {
  const bypass = [process.env.no_proxy || process.env.NO_PROXY, '127.0.0.1']
    .filter(Boolean)
    .join(',');
  process.env.no_proxy = process.env.NO_PROXY = bypass;
  const relay = await modelRelay(process.env.AURIGA_CLOUD_NETWORK);
  process.env.AURIGA_CLOUD_MODEL_KEY = relay.key;
  process.env.AURIGA_CLOUD_MODEL_PORT = String(relay.port);
}
