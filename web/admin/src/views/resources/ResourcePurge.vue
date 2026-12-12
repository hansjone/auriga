<script setup lang="ts">
/* global AbortController */
import { computed, onScopeDispose, ref, shallowRef } from 'vue';
import { ElButton, ElInput, ElMessage } from 'element-plus';
import { useI18n } from 'vue-i18n';
import { isApiError } from '@auriga/shared';
import AdminDialog from '../../admin/AdminDialog.vue';
import {
  catalogKey,
  resourceCatalogApi as api,
  type CatalogPackage,
} from '../../admin/resourceCatalogApi';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { fileSize } from '../../admin/versionCleanup';

const props = defineProps<{ pack: CatalogPackage; disabled: boolean }>();
const emit = defineEmits<{ deleted: [] }>();
const { t, te } = useI18n({
  useScope: 'local',
  fallbackRoot: false,
  messages: catalogMessages,
});
const open = ref(false);
const busy = ref(false);
const loading = ref(false);
const error = ref('');
const name = ref('');
const preview =
  shallowRef<Awaited<ReturnType<typeof api.purgePreview>>['data']>();
const ready = computed(
  () =>
    !props.disabled &&
    !busy.value &&
    open.value &&
    preview.value?.reasons.length === 0 &&
    name.value === preview.value.name &&
    name.value === props.pack.name &&
    !!name.value,
);

let request: AbortController | undefined;
onScopeDispose(() => request?.abort());
function close() {
  request?.abort();
  open.value = false;
  name.value = '';
  preview.value = undefined;
}

async function refresh() {
  if (busy.value || props.disabled) return;
  close();
  request = new AbortController();
  const { signal } = request;
  open.value = true;
  loading.value = true;
  error.value = '';
  try {
    const { data, etag } = await api.purgePreview(props.pack.id, signal);
    if (signal.aborted) return;
    if (
      !/^[a-f0-9]{64}$/.test(data.token) ||
      etag !== `"${data.token}"` ||
      data.name !== props.pack.name ||
      !Array.isArray(data.reasons)
    ) {
      error.value = 'conflict';
      return;
    }
    preview.value = data;
  } catch (e) {
    if (!signal.aborted)
      error.value = isApiError(e) && e.status === 403 ? 'forbidden' : 'failed';
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

async function confirm() {
  if (!ready.value || !preview.value || !request) return;
  const { signal } = request;
  const { token } = preview.value;
  busy.value = true;
  try {
    const result = await api.purge(
      props.pack.id,
      { token, name: name.value },
      catalogKey(),
      signal,
    );
    if (signal.aborted) return;
    ElMessage.success(
      result.pendingFiles
        ? t('purgePending', { count: result.pendingFiles })
        : t('purgeDone'),
    );
    close();
    emit('deleted');
  } catch (e) {
    if (signal.aborted) return;
    preview.value = undefined;
    name.value = '';
    error.value =
      isApiError(e) && [409, 412].includes(e.status)
        ? 'conflict'
        : isApiError(e) && e.status === 403
          ? 'forbidden'
          : 'failed';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ElButton
    type="danger"
    plain
    :disabled="disabled || busy"
    data-testid="detail-purge-package"
    @click="refresh"
    >{{ t('purgePackage') }}</ElButton
  >
  <AdminDialog
    :open="open"
    :locked="busy"
    :title="t('purgePackage')"
    width="min(540px, 94vw)"
    @close="close"
  >
    <div class="purge-form">
      <strong>{{ pack.name }}</strong>
      <p class="org-error">{{ t('purgeWarning') }}</p>
      <p v-if="loading" role="status">{{ t('impactLoading') }}</p>
      <p v-if="error" class="org-error" role="alert">{{ t(error) }}</p>
      <template v-if="preview">
        <p>
          {{
            t('purgeSummary', {
              versions: preview.versionCount,
              total: fileSize(preview.totalBytes),
              reclaimable: fileSize(preview.reclaimableBytes),
              assignments: preview.assignmentCount,
              installations: preview.installationCount,
            })
          }}
        </p>
        <div
          v-if="preview.reasons.length"
          class="resource-blocker"
          role="alert"
        >
          {{ t('purgeBlocked') }}
          <ul>
            <li v-for="reason in preview.reasons" :key="reason">
              {{ te('purge_' + reason) ? t('purge_' + reason) : reason }}
            </li>
          </ul>
        </div>
        <label v-else
          >{{ t('purgeConfirm', { name: preview.name }) }}
          <ElInput
            v-model="name"
            autocomplete="off"
            :disabled="busy"
            data-testid="purge-name"
          />
        </label>
      </template>
      <div class="purge-actions">
        <ElButton :disabled="busy" @click="close">{{ t('cancel') }}</ElButton>
        <ElButton
          v-if="!preview || preview.reasons.length"
          data-testid="purge-refresh"
          :loading="loading"
          :disabled="disabled"
          @click="refresh"
          >{{ t('refresh') }}</ElButton
        >
        <ElButton
          v-else
          type="danger"
          data-testid="purge-confirm"
          :loading="busy"
          :disabled="!ready"
          @click="confirm"
          >{{ t('purgePackage') }}</ElButton
        >
      </div>
    </div>
  </AdminDialog>
</template>
<style scoped>
.purge-form {
  display: grid;
  gap: 12px;
  overflow-wrap: anywhere;
}
.purge-form p {
  margin: 0;
}
.purge-form label {
  display: grid;
  gap: 6px;
}
.purge-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.purge-actions .el-button + .el-button {
  margin-left: 0;
}
</style>
