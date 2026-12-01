import { expect, it, vi } from 'vitest';
import { DesktopCatalog } from '../src/desktop-catalog';
import { AurigaTeamPanel } from '../src/TeamPanel';

type CatalogSchedulerHarness = {
  snapshot?: { installations: { items: unknown[] } };
  run(
    work: (signal: AbortSignal) => Promise<void> | void,
    resume?: boolean,
  ): Promise<void>;
  mutate<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T>;
};

function schedulerOf(catalog: DesktopCatalog): CatalogSchedulerHarness {
  return catalog as unknown as CatalogSchedulerHarness;
}

it('suspend discards queued reads and manual refresh cannot restore write authority', async () => {
  const catalog = new DesktopCatalog(vi.fn(), { ownerId: 'owner' });
  // Exercise the work scheduler directly to isolate the cancellation race.
  const scheduler = schedulerOf(catalog);
  let release!: () => void;
  const pending = scheduler.run(async (signal: AbortSignal) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    expect(signal.aborted).toBe(true);
  });
  const queued = vi.fn();
  await scheduler.run(queued);
  catalog.suspend();
  release();
  await pending;
  await catalog.refresh();
  expect(queued).not.toHaveBeenCalled();
  await expect(
    catalog.act({ packageId: 'p', versionId: 'v', revision: 1 }, 'skill'),
  ).rejects.toThrow();
  catalog.dispose();
});

it('suspend aborts writes and leaves uncertain writes fenced', async () => {
  const catalog = new DesktopCatalog(vi.fn(), { ownerId: 'owner' });
  const scheduler = schedulerOf(catalog);
  scheduler.snapshot = { installations: { items: [] } };
  let signal!: AbortSignal;
  let release!: () => void;
  const pending = scheduler.mutate(async (active: AbortSignal) => {
    signal = active;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  catalog.suspend();
  expect(signal.aborted).toBe(true);
  release();
  await pending;
  expect(catalog.stale).toBe(true);
  await expect(scheduler.mutate(vi.fn())).rejects.toThrow();
  catalog.dispose();
});

it('resume during aborted in-flight work queues a fresh read', async () => {
  const catalog = new DesktopCatalog(vi.fn(), { ownerId: 'owner' });
  const scheduler = schedulerOf(catalog);
  let release!: () => void;
  const pending = scheduler.run(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  catalog.suspend();
  const resumed = vi.fn();
  vi.spyOn(catalog, 'refresh').mockImplementation(() => scheduler.run(resumed));
  await catalog.resume();
  release();
  await pending;
  expect(resumed).toHaveBeenCalledTimes(1);
  catalog.dispose();
});

it('a scope suspended before panel creation cannot start a late prefetch', async () => {
  const scope = { ownerId: 'owner' };
  const fetch = vi.fn();
  AurigaTeamPanel.suspendCatalog(scope);
  AurigaTeamPanel.prefetchCatalog({
    mode: 'connect',
    protocol: 1,
    fetch,
    catalogSession: scope,
  });
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  AurigaTeamPanel.clearCatalog(scope);
});
