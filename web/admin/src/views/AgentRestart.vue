<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import {
  isApiError,
  type CloudAgent,
  type WorkspaceComponents,
} from '@auriga/shared';
import { apiClient } from '../api';
import AdminFormDialog from '../admin/ui/AdminFormDialog.vue';

const props = defineProps<{ agent: CloudAgent }>();
const emit = defineEmits<{
  close: [];
  saved: [agent: CloudAgent];
  invalidated: [
    reason:
      | 'expired'
      | 'forbidden'
      | 'changed'
      | 'restartVerify'
      | 'restartBusy'
      | 'restartUncertain',
  ];
}>();
const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      title: '重启整个实例？',
      impact:
        '这会断开此实例上所有成员和管理员的连接，可能中断正在运行的任务。请先通知大家保存工作。',
      retained: '已保存的数据、插件和访问权限会保留。',
      cancel: '取消',
      confirm: '确认重启',
      working: '正在重启…',
    },
    en: {
      title: 'Restart the entire instance?',
      impact:
        'All members and administrators on this instance will disconnect. Running tasks may be interrupted. Ask everyone to save their work first.',
      retained: 'Saved data, plugins and access permissions will be retained.',
      cancel: 'Cancel',
      confirm: 'Confirm restart',
      working: 'Restarting…',
    },
  },
});
const busy = ref(false);
const controller = new globalThis.AbortController();
onBeforeUnmount(() => controller.abort());

async function restart() {
  const { agent } = props;
  const { signal } = controller;
  if (busy.value || signal.aborted || agent.status !== 'ready') return;
  busy.value = true;
  const request: WorkspaceComponents['schemas']['CloudAccessVersion'] = {
    accessVersion: agent.accessVersion,
  };
  try {
    const response = await apiClient.post<Response>(
      '/api/workspace/v1/admin/agents/' + agent.instanceId + '/restart',
      request,
      {
        signal: globalThis.AbortSignal.any([
          signal,
          globalThis.AbortSignal.timeout(60_000),
        ]),
        cache: 'no-store',
        redirect: 'error',
        responseType: 'response',
      },
    );
    const result =
      response.status === 200 &&
      response.headers
        .get('content-type')
        ?.split(';')[0]
        ?.trim()
        .toLowerCase() === 'application/json' &&
      (await response.json());
    if (signal.aborted) return;
    if (result?.restarted !== true || Object.keys(result).length !== 1)
      return emit('invalidated', 'restartUncertain');
    emit('saved', agent);
  } catch (e) {
    if (signal.aborted) return;
    if (isApiError(e)) {
      if (e.status === 401) return emit('invalidated', 'expired');
      if (e.status === 403)
        return emit(
          'invalidated',
          e.problem.code === 'iam.step_up_required'
            ? 'restartVerify'
            : 'forbidden',
        );
      if (e.status === 404 || e.status === 412)
        return emit('invalidated', 'changed');
      if (e.status === 409) return emit('invalidated', 'restartBusy');
    }
    emit('invalidated', 'restartUncertain');
  }
}
</script>

<template>
  <AdminFormDialog
    open
    :title="t('title')"
    width="min(460px, 94vw)"
    :locked="busy"
    @close="emit('close')"
  >
    <p>
      <strong>{{ agent.name }}</strong
      ><br /><code>{{ agent.instanceId }}</code>
    </p>
    <p>{{ t('impact') }}</p>
    <p>{{ t('retained') }}</p>
    <template #footer>
      <ElButton data-cancel-restart :disabled="busy" @click="emit('close')">{{
        t('cancel')
      }}</ElButton>
      <ElButton
        type="danger"
        data-confirm-restart
        :loading="busy"
        :disabled="busy"
        @click="restart"
        >{{ t(busy ? 'working' : 'confirm') }}</ElButton
      >
    </template>
  </AdminFormDialog>
</template>

<style scoped>
p {
  line-height: 1.6;
  margin: 0 0 0.6rem;
  overflow-wrap: anywhere;
}
code {
  color: var(--auriga-muted);
  font-size: var(--auriga-font-sm);
}
</style>
