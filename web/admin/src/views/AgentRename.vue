<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton, ElInput } from 'element-plus';
import { isApiError, type CloudAgent } from '@auriga/shared';
import { apiClient } from '../api';
import AdminFormDialog from '../admin/ui/AdminFormDialog.vue';

const props = defineProps<{ agent: CloudAgent }>();
const emit = defineEmits<{
  close: [];
  saved: [instanceId: string, name: string];
  invalidated: [reason: 'forbidden' | 'nameChanged' | 'nameUncertain'];
}>();
const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      title: '重命名 Agent',
      deployment: '部署名称',
      label: '显示名称',
      hint: '新名称将在管理台和门户显示。部署名称和访问权限保持不变。',
      invalid: '请输入 1 至 64 个字符的有效名称。',
      verify: '请完成二次验证后重新保存。',
      cancel: '取消',
      save: '保存',
    },
    en: {
      title: 'Rename agent',
      deployment: 'Deployment name',
      label: 'Display name',
      hint: 'The new name appears in the console and portal. The deployment name and permissions stay the same.',
      invalid: 'Enter a valid name of 1 to 64 characters.',
      verify: 'Complete verification and save again.',
      cancel: 'Cancel',
      save: 'Save',
    },
  },
});
const draft = ref(props.agent.name);
const name = computed(() => draft.value.trim());
const valid = computed(
  () => name.value.length > 0 && [...name.value].length <= 64,
);
const busy = ref(false);
const error = ref('');
const controller = new globalThis.AbortController();
onBeforeUnmount(() => controller.abort());
async function save() {
  const { instanceId, nameVersion } = props.agent;
  const next = name.value;
  if (!valid.value || !nameVersion || busy.value || next === props.agent.name)
    return;
  const { signal } = controller;
  busy.value = true;
  error.value = '';
  try {
    const response = await apiClient.post<Response>(
      '/api/workspace/v1/admin/agents/' + instanceId + '/name',
      { name: next, nameVersion },
      {
        signal,
        cache: 'no-store',
        redirect: 'error',
        responseType: 'response',
      },
    );
    if (signal.aborted) return;
    if (response.status !== 204) return emit('invalidated', 'nameUncertain');
    emit('saved', instanceId, next);
  } catch (e) {
    if (signal.aborted) return;
    if (isApiError(e)) {
      if (e.status === 400 || e.status === 422) {
        error.value = 'invalid';
        return;
      }
      if (e.status === 403 && e.problem.code === 'iam.step_up_required') {
        error.value = 'verify';
        return;
      }
      if (e.status === 401 || e.status === 403)
        return emit('invalidated', 'forbidden');
      if ([404, 409, 412].includes(e.status))
        return emit('invalidated', 'nameChanged');
    }
    emit('invalidated', 'nameUncertain');
  } finally {
    busy.value = false;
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
    <form @submit.prevent="save">
      <label for="agent-display-name">{{ t('label') }}</label>
      <ElInput
        id="agent-display-name"
        v-model="draft"
        :disabled="busy"
        aria-describedby="agent-name-hint"
        @input="error = ''"
      />
      <p v-if="!valid || error" role="alert">
        {{ t(!valid ? 'invalid' : error) }}
      </p>
      <p id="agent-name-hint">{{ t('hint') }}</p>
      <p v-if="agent.deploymentName">
        {{ t('deployment') }} · <code>{{ agent.deploymentName }}</code>
      </p>
    </form>
    <template #footer>
      <ElButton :disabled="busy" @click="emit('close')">{{
        t('cancel')
      }}</ElButton>
      <ElButton
        type="primary"
        data-save-agent-name
        :loading="busy"
        :disabled="busy || !valid || name === agent.name"
        @click="save"
        >{{ t('save') }}</ElButton
      >
    </template>
  </AdminFormDialog>
</template>

<style scoped>
label {
  display: block;
  margin-bottom: 0.4rem;
}
p {
  line-height: 1.6;
  color: var(--auriga-muted);
  margin: 0.6rem 0 0;
  overflow-wrap: anywhere;
}
[role='alert'] {
  color: var(--auriga-danger);
}
</style>
