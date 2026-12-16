import { join } from 'node:path';

// Test-only composition of public plugins. The real query service reads
// the live data and JSONL directly, including cold history after detach.
export async function publicSessions(load, root) {
  const { Context } = await load('@deepseek-ai/cordis');
  const owner = new Context();
  if (root)
    await owner.plugin(
      await load('@deepseek-ai/dsh-session-persistence-jsonl'),
      { root, compression: 'none' },
    );
  for (const plugin of [
    'session-data-persisted',
    'session-store',
    'session-projection',
  ]) {
    await owner.plugin((await load('@deepseek-ai/dsh-' + plugin)).default);
  }
  if (root)
    await owner.plugin(
      (await load('@deepseek-ai/dsh-session-query-sqlite')).default,
      { path: join(root, 'query.sqlite'), openAt: 'never' },
    );
  const store = owner.sessions;
  const handles = new Map(),
    detachers = new Map();
  async function attach(id, meta, mode) {
    const handle =
      mode === 'create'
        ? await owner.sessionData.create(id, meta)
        : await owner.sessionData.open(id, { mode: 'write' });
    handles.set(id, handle);
    const session = store.prepare(handle, { mode });
    await handle.flush();
    detachers.set(id, store.enter(session));
    store.announce(session);
    return session;
  }
  async function detach(id) {
    detachers.get(id)?.();
    detachers.delete(id);
    await handles.get(id)?.close();
    handles.delete(id);
  }
  async function dispose() {
    for (const id of handles.keys()) await detach(id);
    await owner.fiber.dispose();
  }
  return {
    owner,
    store,
    detach,
    dispose,
    create: (id, meta) => attach(id, meta, 'create'),
    restore: (id) => attach(id, undefined, 'restore'),
  };
}
