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

// Fetch chunks can be any size. Reassemble only the next hash block group,
// retaining a view of the unread part of the last network chunk.
async function hashResponse(
  response: Response,
  size: number,
  signal: AbortSignal,
  progress: (percentage: number) => void,
) {
  if (!response.body) throw new SizeMismatch();
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) !== size) throw new SizeMismatch();
    let rest: Uint8Array = new Uint8Array();
    const hash = await sha256FromReader(
      size,
      async (start, end) => {
        const buf = new Uint8Array(end - start);
        let offset = 0;
        while (offset < buf.length) {
          signal.throwIfAborted();
          if (!rest.length) {
            const next = await reader.read();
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
    if (rest.length || !(await reader.read()).done) throw new SizeMismatch();
    return hash;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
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
    if (!(await onlineManifestMatches(release, signal)))
      return 'archiveChanged';
    signal.throwIfAborted();
    const response = await publicApi.get<Response>(packagePath(release), {
      ...options,
      headers: { Accept: 'application/octet-stream' },
      signal,
      responseType: 'response',
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      return 'archiveUnavailable';
    }
    const digest = await hashResponse(
      response,
      release.sizeBytes,
      signal,
      progress,
    );
    signal.throwIfAborted();
    if (digest !== release.sha256) return 'archiveHashMismatch';
    // A replacement or withdrawal during a long download invalidates the result.
    return (await onlineManifestMatches(release, signal))
      ? 'archiveMatched'
      : 'archiveChanged';
  } catch (error) {
    return error instanceof SizeMismatch
      ? 'archiveSizeMismatch'
      : 'archiveUnavailable';
  }
}
