import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  catalogArchiveFilename,
  downloadCatalogArchive,
  type CatalogVersion,
} from './resourceCatalogApi';

describe('catalog archive download helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('builds safe filenames for plugins (.tgz) and skills (.tar.gz)', () => {
    expect(
      catalogArchiveFilename({
        kind: 'plugin',
        packageId: 'pkg-1',
        version: '1.5.5',
        manifest: { name: '@local/cnms-helper' } as CatalogVersion['manifest'],
      }),
    ).toBe('local-cnms-helper-1.5.5.tgz');

    expect(
      catalogArchiveFilename({
        kind: 'skill',
        packageId: 'pkg-2',
        version: '2.0.0',
        manifest: { name: 'netx-biz-state' } as CatalogVersion['manifest'],
      }),
    ).toBe('netx-biz-state-2.0.0.tar.gz');
  });

  it('fetches payload artifact and triggers browser download', async () => {
    vi.useFakeTimers();
    const blobBytes = new Uint8Array([1, 2, 3, 4]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(blobBytes, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      }),
    );
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createUrl = vi.fn().mockReturnValue('blob:mock-archive');
    const revokeUrl = vi.fn();
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = revokeUrl;
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    try {
      const version = {
        id: 'ver-1',
        packageId: 'pkg-1',
        kind: 'plugin',
        version: '1.2.3',
        manifest: {
          name: '@scope/my-plugin',
          artifacts: [{ id: 'art-1', role: 'payload' }],
        },
      } as unknown as CatalogVersion;

      const filename = await downloadCatalogArchive(version);
      expect(filename).toBe('scope-my-plugin-1.2.3.tgz');
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/resource/v1/catalog/packages/pkg-1/versions/ver-1/artifacts/art-1',
        expect.objectContaining({
          credentials: 'same-origin',
          cache: 'no-store',
        }),
      );
      expect(createUrl).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(revokeUrl).toHaveBeenCalledWith('blob:mock-archive');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('throws no_downloadable_artifact when version has no artifacts', async () => {
    const version = {
      id: 'ver-2',
      packageId: 'pkg-2',
      kind: 'skill',
      version: '1.0.0',
      manifest: { name: 'empty-skill', artifacts: [] },
    } as unknown as CatalogVersion;
    await expect(downloadCatalogArchive(version)).rejects.toThrow(
      'no_downloadable_artifact',
    );
  });
});
