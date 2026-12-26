import type { TenantUsage } from './aiUsageApi';

type ReadPage = (
  cursor?: string,
) => Promise<{ items: TenantUsage[]; nextCursor?: string }>;

const DAY = 86400000;

export function usageDays(rows: TenantUsage[], since: number, count: number) {
  const days = Array.from({ length: count }, (_, i) => ({
    day: new Date(since + i * DAY).toISOString().slice(0, 10),
    requests: 0,
  }));
  for (const row of rows) {
    const day = days[Math.floor((Date.parse(row.createdAt) - since) / DAY)];
    if (day) day.requests++;
  }
  return days;
}

// Both ledgers are newest-first. Keep a single UTC boundary across page reads.
export async function readUsageWindow(
  read: ReadPage,
  signal: AbortSignal,
  count: number,
  maxPages: number,
) {
  const now = Date.now();
  const since = Math.floor(now / DAY) * DAY - (count - 1) * DAY;
  const rows: TenantUsage[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    signal.throwIfAborted();
    const result = await read(cursor);
    signal.throwIfAborted();
    for (const row of result.items) {
      const time = Date.parse(row.createdAt);
      if (!Number.isFinite(time)) throw new Error('Invalid usage timestamp');
      if (time < since) return { rows, since, complete: true };
      if (time <= now) rows.push(row);
    }
    cursor = result.nextCursor;
    if (!cursor) return { rows, since, complete: true };
    if (seen.has(cursor)) throw new Error('Repeated usage cursor');
    seen.add(cursor);
  }
  return { rows, since, complete: false };
}
