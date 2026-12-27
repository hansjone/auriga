<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import {
  isApiError,
  type CloudAgent,
  type WorkspaceComponents,
} from '@auriga/shared';
import { apiClient } from '../api';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';

type Change = WorkspaceComponents['schemas']['CloudSharingChange'] & {
  action: 'enable' | 'disable' | 'resume';
};
const props = defineProps<{
  agent: CloudAgent;
  canReadNetwork: boolean;
  action: unknown;
  version: unknown;
}>();
const emit = defineEmits<{
  close: [];
  saved: [instanceId: string, accessVersion: string, action: Change['action']];
}>();
const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      title: '确认多用户设置',
      enable: '开启多用户',
      disable: '关闭多用户',
      resume: '恢复消息网络',
      enableInfo:
        '初始名单为空，请在开启后添加成员。每人使用自己的工作区、会话和个人插件，仅向互相信任的团队成员开放。消息网络配置完成后，主进程和每位共享成员可分别使用独立地址（1+N）。旧版镜像仍会自动暂停消息网络。',
      viewNetwork: '可在“消息网络”查看在线状态。',
      askNetwork: '如需确认在线状态，请联系有消息网络权限的管理员。',
      disableAllInfo:
        '将撤销所有用户的门户访问，清除指定名单并断开连接。个人数据保留。',
      disableEmptyInfo:
        '当前指定名单为空。关闭后，需重新开启多用户才能添加共享成员。个人数据保留。',
      disableInfo:
        '将撤销全部 {count} 名成员的门户访问，并断开他们的连接。个人数据保留。',
      disableNetwork:
        '主进程可以继续使用已配置的消息网络。若旧版镜像已暂停消息网络，可稍后在维护界面恢复。',
      resumeInfo:
        '这台 Agent 将恢复原来的消息网络设置，已配置的消息连接可以重新建立。此操作不授予门户访问权。',
      cancel: '取消',
      changed: '实例状态或授权已变化。请回到维护界面刷新后重新操作。',
      forbidden:
        '本次登录未进入这台 Agent 的维护界面，或维护权限已变化。请重新打开管理界面。',
      busy: '上一次使用尚未结束。请稍候再试。',
      verify:
        '需要近期身份验证。请重新登录管理台，重新打开管理界面后再确认多用户设置。',
      uncertain:
        '未能确认结果，消息网络可能保持暂停。请回维护界面刷新，核实当前状态后再试。',
    },
    en: {
      title: 'Confirm sharing settings',
      enable: 'Enable team access',
      disable: 'Disable team access',
      resume: 'Resume messaging',
      enableInfo:
        'The roster starts empty. Add only trusted teammates after enabling team access. Each member has their own workspace, conversations and personal plugins. Once messaging is configured, the main worker and each member can use separate addresses (1+N). Legacy images still pause messaging automatically.',
      viewNetwork: 'Check online status in Message network.',
      askNetwork:
        'Ask an administrator with message network access to check online status.',
      disableAllInfo:
        'Revoke portal access for all users, clear the roster and disconnect users. Personal data is retained.',
      disableEmptyInfo:
        'The selected member list is empty. Enable team access again to add members later. Personal data will be retained.',
      disableInfo:
        'Everyone on the list ({count}) will lose portal access and be disconnected. Personal data will be retained.',
      disableNetwork:
        'The main worker can continue to use configured messaging. If a legacy image paused messaging, you can resume it in the admin view.',
      resumeInfo:
        'Allow the existing messaging connections to reconnect. This action does not grant portal access.',
      cancel: 'Cancel',
      changed:
        'The deployment or permissions changed. Refresh the admin view before trying again.',
      forbidden:
        'Reopen this agent from the admin console. The maintenance session is missing or your permissions have changed.',
      busy: 'The previous session is still closing. Try again shortly.',
      verify:
        'Sign in to the admin console again and reopen the agent admin view before confirming the settings.',
      uncertain:
        'The result is unknown. Messaging may still be paused. Refresh the admin view to check the current state.',
    },
  },
});
const busy = ref(false);
const error = ref('');
const controller = new globalThis.AbortController();
onBeforeUnmount(() => controller.abort());
// A deep link may preselect an action. Only the submit button executes it.
const change = computed<Change | undefined>(() => {
  const { agent, action, version } = props;
  if (agent.accessVersion !== version || agent.status !== 'ready')
    return undefined;
  if (
    ((action === 'enable' || action === 'resume') &&
      agent.mode === 'unpublished') ||
    (action === 'disable' && agent.mode === 'shared')
  )
    return { accessVersion: version, action };
  return undefined;
});
const description = computed(() => {
  const action = change.value?.action;
  if (!action) return '';
  if (action !== 'disable') return t(action + 'Info');
  if (props.agent.allUsers) return t('disableAllInfo');
  const count = props.agent.sharedMemberIds?.length ?? 0;
  return count ? t('disableInfo', { count }) : t('disableEmptyInfo');
});
async function confirm() {
  const body = change.value;
  if (!body || busy.value) return;
  const { signal } = controller;
  busy.value = true;
  error.value = '';
  try {
    const result = await apiClient.post<
      WorkspaceComponents['schemas']['CloudAccessVersion']
    >(
      '/api/workspace/v1/admin/agents/' + props.agent.instanceId + '/sharing',
      body,
      { signal, cache: 'no-store', redirect: 'error' },
    );
    if (signal.aborted) return;
    if (
      !result ||
      typeof result.accessVersion !== 'string' ||
      !/^[a-f0-9]{64}$/.test(result.accessVersion)
    ) {
      error.value = 'uncertain';
      return;
    }
    emit('saved', props.agent.instanceId, result.accessVersion, body.action);
  } catch (e) {
    if (signal.aborted) return;
    if (isApiError(e)) {
      if (e.status === 409) {
        // Resuming consumes the version before contacting the runtime.
        error.value = body.action === 'resume' ? 'changed' : 'busy';
        return;
      }
      if (e.status === 404 || e.status === 412) {
        error.value = 'changed';
        return;
      }
      if (e.status === 401 || e.status === 403) {
        error.value =
          e.problem.code === 'iam.step_up_required' ? 'verify' : 'forbidden';
        return;
      }
    }
    error.value = 'uncertain';
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <AdminDetailDrawer
    open
    :title="t('title')"
    :locked="busy"
    size="min(460px, 100%)"
    @close="emit('close')"
  >
    <section>
      <h2>{{ agent.name }}</h2>
      <code>{{ agent.instanceId }}</code>
      <p v-if="change">{{ description }}</p>
      <p v-if="change?.action === 'enable'">
        {{ t(canReadNetwork ? 'viewNetwork' : 'askNetwork') }}
      </p>
      <p v-if="change?.action === 'disable'">{{ t('disableNetwork') }}</p>
      <p v-if="error || !change" role="alert">{{ t(error || 'changed') }}</p>
    </section>
    <template #footer>
      <ElButton :disabled="busy" @click="emit('close')">{{
        t('cancel')
      }}</ElButton>
      <ElButton
        v-if="change && (!error || error === 'busy')"
        :type="change.action === 'disable' ? 'danger' : 'primary'"
        data-confirm-sharing
        :disabled="busy"
        :loading="busy"
        @click="confirm"
        >{{ t(change.action) }}</ElButton
      >
    </template>
  </AdminDetailDrawer>
</template>
<style scoped>
section {
  overflow-wrap: anywhere;
  line-height: 1.65;
}
h2 {
  margin: 0;
  font-size: var(--auriga-font-lg);
}
code {
  color: var(--auriga-muted);
  font-size: var(--auriga-font-sm);
}
[role='alert'] {
  color: var(--auriga-danger);
}
</style>
