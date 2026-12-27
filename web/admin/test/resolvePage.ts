import { expect } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { router } from '../src/router';

export async function resolvePage(path: string) {
  const isolated = createRouter({
    history: createMemoryHistory(),
    routes: router.options.routes,
  });
  await isolated.push(path);
  expect(isolated.currentRoute.value.path).toBe(path);
  return isolated.currentRoute.value.matched.at(-1)?.components?.default;
}
