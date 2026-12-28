import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { isApiError } from '@auriga/shared';
import { adminApi } from './api';
import { orgError } from './useOrgActions';
type T = (key: string) => string;
/** Writes are never replayed after an unknown result; reload the authoritative queue first. */
export function useOpsRuntime<V>(
  read: string,
  fetchValue: () => Promise<V>,
  t: T,
) {
  const value = shallowRef<V>();
  const permissions = ref<string[]>([]);
  const busy = ref(false);
  const error = ref('');
  const setupRequired = ref(false);
  const notice = ref('');
  const uncertain = ref(false);
  const pending = shallowRef<{
    message: string;
    permission: string;
    run: (signal: AbortSignal) => Promise<unknown>;
  }>();
  const controller = new globalThis.AbortController();
  let alive = true;
  async function refresh() {
    try {
      const result = await fetchValue();
      if (alive) {
        value.value = result;
        uncertain.value = false;
      }
    } catch (e) {
      if (!alive) return;
      value.value = undefined;
      setupRequired.value =
        isApiError(e) &&
        e.status === 503 &&
        e.problem.code === 'common.unavailable' &&
        e.problem.params?.reason === 'ops.runtime_disabled';
      if (!setupRequired.value) error.value = orgError(e, t);
    }
  }
  async function authorize() {
    const membership = await adminApi.membership();
    if (!alive) return false;
    permissions.value = membership.permissions;
    const member = membership.member;
    if (
      !membership.permissions.includes(read) ||
      (read === 'ops.inventory.read' &&
        (member?.status !== 'active' ||
          member.memberType !== 'member' ||
          !member.roleKeys?.includes('owner')))
    ) {
      value.value = undefined;
      error.value = t('forbidden');
      return false;
    }
    return true;
  }
  async function readStatus(keepVisible: boolean) {
    if (busy.value || pending.value || (keepVisible && uncertain.value)) return;
    busy.value = true;
    error.value = '';
    setupRequired.value = false;
    if (!keepVisible) value.value = undefined;
    notice.value = '';
    try {
      if (!(await authorize())) return;
      await refresh();
    } catch (e) {
      if (alive) {
        value.value = undefined;
        error.value = orgError(e, t);
      }
    } finally {
      if (alive) busy.value = false;
    }
  }
  function ask(
    message: string,
    permission: string,
    run: (signal: AbortSignal) => Promise<unknown>,
  ) {
    if (
      !alive ||
      busy.value ||
      pending.value ||
      setupRequired.value ||
      uncertain.value ||
      !permissions.value.includes(permission)
    )
      return;
    pending.value = { message, permission, run };
  }
  async function confirm() {
    const action = pending.value;
    if (!action || busy.value) return;
    busy.value = true;
    error.value = '';
    notice.value = '';
    try {
      if (!(await authorize()) || !alive) return;
      if (!permissions.value.includes(action.permission)) {
        error.value = t('forbidden');
        return;
      }
      uncertain.value = true;
      await action.run(controller.signal);
      if (!alive) return;
      notice.value = t('accepted');
      await refresh();
    } catch (e) {
      if (alive) {
        value.value = undefined;
        error.value = orgError(e, t);
      }
    } finally {
      if (alive) {
        pending.value = undefined;
        busy.value = false;
      }
    }
  }
  onBeforeUnmount(() => {
    alive = false;
    controller.abort();
    pending.value = undefined;
  });
  return {
    value,
    permissions,
    busy,
    setupRequired,
    error: computed(() =>
      setupRequired.value
        ? t(
            read === 'ops.inventory.read'
              ? 'inventoryDisabled'
              : 'backupsDisabled',
          )
        : error.value,
    ),
    notice,
    uncertain,
    pending,
    load: () => readStatus(false),
    follow: () => readStatus(true),
    ask,
    confirm,
  };
}

// Mirror OpsRuntimeService.requireWorker only as a hint. The server decides whether to accept a request.
export function staleReport(reportedAt: string, now = Date.now()) {
  const age = now - Date.parse(reportedAt);
  return !Number.isFinite(age) || age > 180000 || age < -30000;
}
