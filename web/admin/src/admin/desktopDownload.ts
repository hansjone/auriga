import { createApiClient } from '@auriga/shared';
import type { components } from '../../../shared/src/generated/resource';
import { sha256FromReader } from './resourceHash';

type Manifest = components['schemas']['DesktopManifest'];
// A public download failing must not invalidate the administrator's session.
const publicApi = createApiClient();
const options = {
  cache: 'no-store',
  credentials: 'omit',
  redirect: 'error',
} as const;

export function sameManifest(a: Manifest, b: Manifest) {
  // Property order is irrelevant to signed integer-canonical JSON.
  const canonical = (value: unknown): string => {
    if (value && typeof value === 'object' && !Array.isArray(value))
      return (
        '{' +
        Object.keys(value)
          .sort()
          .map(
            (key) =>
              JSON.stringify(key) +
              ':' +
              canonical((value as Record<string, unknown>)[key]),
          )
          .join(',') +
        '}'
      );
    return JSON.stringify(value);
  };
  return canonical(a) === canonical(b);
}

export async function onlineManifestMatches(
  release: Manifest,
  signal?: AbortSignal,
) {
  const latest = await publicApi.get<Manifest>(
    `/api/resource/v1/desktop/latest?channel=${release.channel}&platform=${release.platform}`,
    { ...options, signal },
  );
  return sameManifest(latest, release);
}
export const packagePath = (release: Manifest) =>
  `/api/resource/v1/desktop/packages/${release.sequence}`;

class SizeMismatch extends Error {}
class ReleaseChanged extends Error {}
const maxResumes = 3;

// A resume keeps the bytes already hashed. Never append a whole-file fallback,
// a different edition, or a range whose start or end is not exactly requested.
async function* packageBytes(
  release: Manifest,
  signal: AbortSignal,
  reconnecting: (active: boolean) => void,
) {
  const size = release.sizeBytes;
  let received = 0;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (attempt) reconnecting(true);
    if (!(await onlineManifestMatches(release, signal)))
      throw new ReleaseChanged();
    signal.throwIfAborted();
    const offset = received;
    const response = await publicApi.get<Response>(packagePath(release), {
      ...options,
      headers: {
        Accept: 'application/octet-stream',
        ...(offset ? { Range: `bytes=${offset}-` } : {}),
      },
      signal,
      responseType: 'response',
    });
    if (!response.body) throw new SizeMismatch();
    const reader = response.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      const range = response.headers.get('content-range');
      if (
        offset
          ? response.status !== 206 ||
            range !== `bytes ${offset}-${size - 1}/${size}`
          : response.status !== 200 || range !== null
      )
        throw new Error('Unexpected installer range');
      const length = response.headers.get('content-length');
      if (length !== null && Number(length) !== size - offset)
        throw new SizeMismatch();
      while (true) {
        const next = await reader.read().catch((error: unknown) => {
          signal.throwIfAborted();
          if (attempt >= maxResumes || received === offset || received === size)
            throw error;
          return null;
        });
        signal.throwIfAborted();
        if (!next) break;
        if (next.done) {
          if (received === size) return;
          // A stream that ends before its declared length was interrupted.
          if (length === null || received === offset || attempt >= maxResumes)
            throw new SizeMismatch();
          break;
        }
        if (!next.value.length) continue;
        if (next.value.length > size - received) throw new SizeMismatch();
        if (attempt && received === offset) reconnecting(false);
        received += next.value.length;
        yield next.value;
      }
    } finally {
      signal.removeEventListener('abort', cancel);
      cancel();
      reader.releaseLock();
    }
  }
}

// Read one hash block group at a time, independent of network chunk boundaries.
async function hashResponse(
  release: Manifest,
  signal: AbortSignal,
  progress: (percentage: number) => void,
  reconnecting: (active: boolean) => void,
) {
  const reader = packageBytes(release, signal, reconnecting);
  try {
    let rest: Uint8Array = new Uint8Array();
    const hash = await sha256FromReader(
      release.sizeBytes,
      async (start, end) => {
        const buf = new Uint8Array(end - start);
        let offset = 0;
        while (offset < buf.length) {
          signal.throwIfAborted();
          if (!rest.length) {
            const next = await reader.next();
            if (next.done) throw new SizeMismatch();
            rest = next.value;
          }
          const count = Math.min(rest.length, buf.length - offset);
          buf.set(rest.subarray(0, count), offset);
          rest = rest.subarray(count);
          offset += count;
        }
        return buf.buffer;
      },
      progress,
    );
    if (rest.length || !(await reader.next()).done) throw new SizeMismatch();
    return hash;
  } finally {
    await reader.return();
  }
}

export type PackageCheck =
  | 'archiveMatched'
  | 'archiveChanged'
  | 'archiveSizeMismatch'
  | 'archiveHashMismatch'
  | 'archiveUnavailable';

export async function checkPublicPackage(
  release: Manifest,
  signal: AbortSignal,
  progress: (percentage: number) => void,
  reconnecting: (active: boolean) => void = () => {},
): Promise<PackageCheck> {
  if (
    !Number.isSafeInteger(release.sequence) ||
    release.sequence < 1 ||
    !Number.isSafeInteger(release.sizeBytes) ||
    release.sizeBytes < 1 ||
    release.sizeBytes > 4294967296 ||
    !/^[a-f0-9]{64}$/.test(release.sha256)
  )
    return 'archiveUnavailable';
  try {
    const digest = await hashResponse(release, signal, progress, reconnecting);
    signal.throwIfAborted();
    if (digest !== release.sha256) return 'archiveHashMismatch';
    // A replacement or withdrawal during a long download invalidates the result.
    return (await onlineManifestMatches(release, signal))
      ? 'archiveMatched'
      : 'archiveChanged';
  } catch (error) {
    if (error instanceof ReleaseChanged) return 'archiveChanged';
    return error instanceof SizeMismatch
      ? 'archiveSizeMismatch'
      : 'archiveUnavailable';
  }
}
