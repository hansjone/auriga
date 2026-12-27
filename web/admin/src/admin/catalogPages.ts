// A repeated cursor or missing response must not make partial coverage look complete.
export class IncompletePreview extends Error {}
export async function collectPages<T>(
  load: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
  signal: AbortSignal,
) {
  const cursors = new Set<string>();
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await load(cursor);
    signal.throwIfAborted();
    items.push(...page.items);
    cursor = page.nextCursor;
    if (cursor) {
      if (cursors.has(cursor)) throw new IncompletePreview();
      cursors.add(cursor);
    }
  } while (cursor);
  return items;
}
