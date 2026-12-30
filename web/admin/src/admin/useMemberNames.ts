import { ref, watch } from 'vue';
import { adminApi } from './api';
import type { AuditEvent } from './auditApi';

const accountId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Resolve only visible accounts. Discard results on navigation or permission changes.
export function useMemberNames(ids: () => (string | undefined)[]) {
  const names = ref(new Map<string, string>());
  watch(
    ids,
    (values, _, invalidate) => {
      names.value = new Map();
      let active = true;
      invalidate(() => {
        active = false;
      });
      const queue = [
        ...new Set(
          values.filter((id): id is string => !!id && accountId.test(id)),
        ),
      ];
      async function resolveNext() {
        while (active && queue.length) {
          const id = queue.pop()!;
          try {
            const member = await adminApi.member(id);
            if (active && member.id === id && member.displayName?.trim())
              names.value.set(id, member.displayName.trim());
          } catch {
            // Missing or inaccessible members keep their original identifiers.
          }
        }
      }
      const workers = Math.min(queue.length, 4);
      for (let i = 0; i < workers; i++) void resolveNext();
    },
    { immediate: true },
  );
  return (id?: string) => (id ? names.value.get(id) : undefined);
}

function targetAccount(target: AuditEvent['target']) {
  if (target?.type === 'account' || target?.type === 'member') return target.id;
}

export function useAuditNames(
  rows: () => AuditEvent[],
  canRead: () => boolean,
  includeTargets = false,
) {
  const name = useMemberNames(() =>
    canRead()
      ? rows().flatMap(({ actor, target }) => [
          actor.type === 'user' ? actor.id : undefined,
          includeTargets && !target?.name ? targetAccount(target) : undefined,
        ])
      : [],
  );
  return {
    actorLabel: (actor: AuditEvent['actor']) =>
      (actor.type === 'user' && name(actor.id)) ||
      actor.id ||
      actor.type ||
      '—',
    targetLabel: (target: AuditEvent['target']) =>
      target?.name || name(targetAccount(target)) || target?.id || '—',
  };
}
