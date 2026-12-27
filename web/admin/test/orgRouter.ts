import { createMemoryHistory, createRouter } from 'vue-router';
import { navigation } from '../src/admin/navigation';

export async function orgRouter(
  target:
    | '/members'
    | '/groups'
    | '/roles'
    | '/invitations'
    | '/invitations?status=active',
) {
  // The page under test is mounted directly. Use real route state and links
  // without mounting a second page or starting duplicate reads.
  const org = navigation.find((item) => item.key === 'navMembers');
  if (!org) throw new Error('Missing organization navigation');
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [...org.children.map(([path]) => path), '/audit'].map((path) => ({
      path,
      component: { render: () => null },
    })),
  });
  await router.push(target);
  return router;
}
