import {
  onBeforeUnmount,
  ref,
  shallowRef,
  reactive,
  shallowReactive,
} from 'vue';
import type { ApiClient } from './api/client';
import { isApiError } from './api/problem';
import {
  CloudAgentError,
  listCloudAgents,
  openCloudAgent,
  type CloudAgent,
} from './cloud-agents';

export const cloudAgentMessages = {
  'zh-CN': {
    ready: '可用',
    unavailable: '暂不可用',
    refresh: '刷新',
    retry: '重试',
    loading: '正在读取 Agent…',
    opening: '正在打开…',
    loadFailed: '暂时无法读取 Agent，请重试。',
    openFailed: '未能打开 Agent，请刷新后重试。',
    configuration: 'Agent 入口配置不完整，请联系管理员。',
    site: '请联系管理员，将门户、管理台和 Agent 配置为相同协议、同一可注册域名下的地址。',
    popup: '新标签页无法打开或已关闭，请允许弹窗后重试。',
    invalid: 'Agent 入口信息无效或已过期，请刷新后重试。',
    exchange: '未能验证 Agent 入口，请刷新后重试。',
    entryUnavailable:
      '工作区暂时不可用，可能还在启动。请稍后重新打开，若仍失败请联系管理员。',
    entryConnection:
      '无法连接 Agent 入口。请检查网络，若仍无法打开，请联系管理员。',
    changed: 'Agent 或访问权限已变更，请刷新后重新选择。',
    forbidden: '没有访问权限，请联系管理员。',
    expired: '登录已过期，请重新登录。',
  },
  en: {
    ready: 'Available',
    unavailable: 'Unavailable',
    refresh: 'Refresh',
    retry: 'Retry',
    loading: 'Loading agents…',
    opening: 'Opening…',
    loadFailed: 'Could not load agents. Try again.',
    openFailed: 'Could not open the agent. Refresh and try again.',
    configuration:
      'The agent entry is not configured correctly. Contact your administrator.',
    site: 'Ask your administrator to use the same scheme and registrable domain for the portal, admin console and agents.',
    popup: 'The new tab was blocked or closed. Allow pop-ups and try again.',
    invalid: 'The agent entry is invalid or expired. Refresh and try again.',
    exchange: 'Could not verify this agent entry. Refresh and try again.',
    entryUnavailable:
      'This workspace is temporarily unavailable. It may still be starting. Try opening it again shortly. If the problem persists, contact your administrator.',
    entryConnection:
      'Cannot reach the agent entry. Check your network and contact your administrator if the problem persists.',
    changed: 'The agent or its access has changed. Refresh and select again.',
    forbidden: 'Access denied. Contact your administrator.',
    expired: 'Your session expired. Sign in again.',
  },
};

function failure(error: unknown, fallback: string) {
  if (error instanceof CloudAgentError) return error.reason;
  if (isApiError(error)) {
    if (error.status === 401) return 'expired';
    if (error.status === 403) return 'forbidden';
    if (error.status === 404 || error.status === 412) return 'changed';
  }
  return fallback;
}

/** Each read creates a new snapshot. Different agents may open concurrently within it. */
export function useCloudAgents(
  client: ApiClient,
  scope: 'me' | 'admin',
  authorize?: () => Promise<boolean>,
) {
  const items = shallowRef<CloudAgent[]>([]);
  const loading = ref(false);
  const error = ref('');
  const opening = shallowReactive(new Map<string, AbortController>());
  const failures = reactive(new Map<string, string>());
  let snapshot = new globalThis.AbortController();

  function cancelOpen(id: string) {
    const attempt = opening.get(id);
    opening.delete(id);
    attempt?.abort();
  }

  function clear() {
    snapshot.abort();
    items.value = [];
    error.value = '';
    loading.value = false;
    for (const id of opening.keys()) cancelOpen(id);
    failures.clear();
  }

  async function refresh() {
    clear();
    snapshot = new globalThis.AbortController();
    const { signal } = snapshot;
    loading.value = true;
    try {
      if (authorize && !(await authorize())) return;
      signal.throwIfAborted();
      const result = await listCloudAgents(client, scope, signal);
      if (!signal.aborted) items.value = result;
    } catch (e) {
      if (!signal.aborted) error.value = failure(e, 'loadFailed');
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }

  async function open(agent: CloudAgent) {
    const id = agent.instanceId;
    if (
      snapshot.signal.aborted ||
      !items.value.includes(agent) ||
      agent.status !== 'ready' ||
      opening.has(id)
    )
      return;
    const attempt = new globalThis.AbortController();
    const { signal } = attempt;
    opening.set(id, attempt);
    failures.delete(id);
    try {
      await openCloudAgent(client, scope, agent, signal);
    } catch (e) {
      if (signal.aborted) return;
      const key = failure(e, 'openFailed');
      if (['expired', 'forbidden', 'changed'].includes(key)) {
        clear();
        error.value = key;
      } else failures.set(id, key);
    } finally {
      // A cancelled request can settle after the user has retried this agent.
      if (opening.get(id) === attempt) opening.delete(id);
    }
  }

  function restore(event: globalThis.PageTransitionEvent) {
    if (event.persisted) globalThis.location.reload();
  }
  globalThis.addEventListener('pagehide', clear);
  globalThis.addEventListener('pageshow', restore);
  onBeforeUnmount(() => {
    clear();
    globalThis.removeEventListener('pagehide', clear);
    globalThis.removeEventListener('pageshow', restore);
  });
  return {
    items,
    loading,
    error,
    opening,
    failures,
    refresh,
    open,
    cancelOpen,
    clear,
  };
}
