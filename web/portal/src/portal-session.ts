import type { Me } from '@auriga/shared';

export function requirePortalSession(me: Me): Me {
  if (
    me?.session?.audience !== 'portal' ||
    me.session.current !== true ||
    !me.account?.id ||
    me.account.status !== 'active'
  )
    throw new Error('Portal session required');
  return me;
}
