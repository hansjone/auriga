import { afterEach, expect, it, vi } from 'vitest';
import { readUsageWindow, usageDays } from './usageWindow';
import type { TenantUsage } from './aiUsageApi';

afterEach(() => {
  vi.restoreAllMocks();
});
const row = (createdAt: string) => ({ createdAt }) as TenantUsage;
const signal = new AbortController().signal;

it('matches UTC daily counts with the window across midnight offsets and stops at the first older entry', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-25T12:00:00Z'));
  const read = vi
    .fn()
    .mockResolvedValueOnce({
      items: [row('2026-12-25T00:05:00+08:00')],
      nextCursor: 'a',
    })
    .mockResolvedValueOnce({
      items: [row('2026-12-19T00:00:00Z'), row('2026-12-18T23:59:59Z')],
      nextCursor: 'b',
    });
  const { rows, since, complete } = await readUsageWindow(read, signal, 7, 2);
  expect(complete).toBe(true);
  expect(rows).toHaveLength(2);
  expect(usageDays(rows, since, 7).map((d) => d.requests)).toEqual([
    1, 0, 0, 0, 0, 1, 0,
  ]);
  expect(read).toHaveBeenLastCalledWith('a');
});
it('marks a capped read incomplete and rejects broken cursors or malformed timestamps', async () => {
  const read = vi.fn().mockResolvedValue({
    items: [row(new Date().toISOString())],
    nextCursor: 'a',
  });
  expect((await readUsageWindow(read, signal, 7, 1)).complete).toBe(false);
  await expect(readUsageWindow(read, signal, 7, 2)).rejects.toThrow(
    'Repeated usage cursor',
  );
  await expect(
    readUsageWindow(async () => ({ items: [row('bad')] }), signal, 7, 1),
  ).rejects.toThrow('Invalid usage timestamp');
});
