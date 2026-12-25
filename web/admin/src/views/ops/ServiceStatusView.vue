<script setup lang="ts">
import { onMounted } from 'vue';
import { isApiError } from '@auriga/shared';
import { ElButton, ElTable, ElTableColumn } from 'element-plus';
import { useAdminI18n } from '../../admin/messages';
import { opsRuntimeApi } from '../../admin/opsRuntimeApi';
import { useOpsRuntime, staleReport } from '../../admin/useOpsRuntime';
import '../../admin/management.css';
const { t } = useAdminI18n();
async function readStatus() {
  try {
    return await opsRuntimeApi.inventory();
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}
const {
  value: deployment,
  busy: opsBusy,
  error: opsError,
  load: loadOps,
} = useOpsRuntime('ops.inventory.read', readStatus, t);
onMounted(() => void loadOps());
</script>
<template>
  <section class="management">
    <div class="head">
      <h1>{{ t('opsServiceStatus') }}</h1>
    </div>
    <section class="details">
      <div class="head">
        <h2>{{ t('opsActualImages') }}</h2>
        <ElButton :disabled="opsBusy" @click="loadOps">{{
          t('refresh')
        }}</ElButton>
      </div>
      <p v-if="opsError" role="alert" class="error">
        {{ opsError }}
      </p>
      <p class="muted">{{ t('opsSnapshot') }}</p>
      <p v-if="opsBusy" role="status">{{ t('loading') }}</p>
      <p v-else-if="deployment === null" role="status">
        {{ t('opsReportUnavailable') }}
      </p>
      <p
        v-else-if="deployment && !deployment.inventory?.reportedAt"
        role="status"
      >
        {{ t('opsReportEmpty') }}
      </p>
      <template v-else-if="deployment">
        <p>
          {{ t('lastUpdated') }}:
          {{ deployment.inventory?.reportedAt || t('unknown') }}
        </p>
        <p
          v-if="
            deployment.inventory?.reportedAt &&
            staleReport(deployment.inventory.reportedAt)
          "
          role="status"
          class="error"
        >
          {{ t('opsReportOld') }}
        </p>
        <ElTable
          :data="deployment.inventory?.items || []"
          :empty-text="t('empty')"
          ><ElTableColumn prop="name" :label="t('name')" /><ElTableColumn
            prop="image"
            :label="t('runtimeImages')" /><ElTableColumn
            prop="imageId"
            :label="t('opsImageId')" /><ElTableColumn
            prop="version"
            :label="t('version')" /><ElTableColumn
            prop="state"
            :label="t('status')"
        /></ElTable>
      </template>
    </section>
  </section>
</template>
