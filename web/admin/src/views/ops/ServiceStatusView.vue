<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue';
import { routeLocationKey } from 'vue-router';
import { isApiError } from '@auriga/shared';
import { ElButton, ElTable, ElTableColumn } from 'element-plus';
import { useAdminI18n } from '../../admin/messages';
import { opsRuntimeApi } from '../../admin/opsRuntimeApi';
import { useOpsRuntime, staleReport } from '../../admin/useOpsRuntime';
import OpsSetupHelp from './OpsSetupHelp.vue';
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
  setupRequired,
  load: loadOps,
} = useOpsRuntime('ops.inventory.read', readStatus, t);
const route = inject(routeLocationKey, undefined);
const now = ref(Date.now());
const inventory = computed(() => deployment.value?.inventory);
const stale = computed(() =>
  staleReport(inventory.value?.reportedAt ?? '', now.value),
);
const target = computed(() => route?.query.service);
const focus = computed(() =>
  inventory.value?.items?.find(
    (row) => target.value && row.healthRef === target.value,
  ),
);
const disk = computed(() => {
  const { freeMiB, minFreeMiB } = inventory.value ?? {};
  if (
    typeof freeMiB !== 'number' ||
    typeof minFreeMiB !== 'number' ||
    freeMiB < 0 ||
    minFreeMiB <= 0
  )
    return undefined;
  return { freeMiB, minFreeMiB, low: freeMiB < minFreeMiB };
});
function health(state: unknown, check: unknown) {
  if (stale.value) return t('opsExpired');
  if (typeof state !== 'string' || !state) return t('opsNoHealth');
  if (state !== 'running') return t('opsNotRunning');
  switch (check) {
    case 'healthy':
      return t('opsHealthy');
    case 'unhealthy':
      return t('opsUnhealthy');
    case 'starting':
      return t('opsStarting');
    default:
      return t('opsNoHealth');
  }
}
let ticker: ReturnType<typeof globalThis.setInterval>;
onMounted(() => {
  void loadOps();
  ticker = globalThis.setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => globalThis.clearInterval(ticker));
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
      <OpsSetupHelp v-if="setupRequired" kind="inventory" />
      <p v-if="!opsError" class="muted">{{ t('opsSnapshot') }}</p>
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
        <p v-if="stale" role="status" class="error">
          {{ t('opsReportStale') }}
        </p>
        <p v-if="target" role="status">
          {{
            focus
              ? focus.name + ' · ' + health(focus.state, focus.health)
              : t('opsTargetMissing')
          }}
        </p>
        <p v-if="disk">
          {{ t('opsDisk') }} · {{ disk.freeMiB }} MiB / {{ t('opsThreshold') }}
          {{ disk.minFreeMiB }} MiB
          <strong v-if="stale">{{ t('opsExpired') }}</strong>
          <strong v-else-if="disk.low" class="error">{{
            t('opsLowSpace')
          }}</strong>
        </p>
        <ElTable
          :data="deployment.inventory?.items || []"
          :empty-text="t('empty')"
          ><ElTableColumn prop="name" :label="t('name')" /><ElTableColumn
            prop="image"
            :label="t('runtimeImages')"
          /><ElTableColumn
            prop="imageId"
            :label="t('opsImageId')"
          /><ElTableColumn prop="version" :label="t('version')" /><ElTableColumn
            prop="state"
            :label="t('status')"
          />
          <ElTableColumn :label="t('opsServiceHealth')">
            <template #default="{ row }">
              <span
                :class="{
                  error:
                    !stale &&
                    row.state === 'running' &&
                    row.health === 'unhealthy',
                }"
                >{{ health(row.state, row.health) }}</span
              >
            </template>
          </ElTableColumn>
        </ElTable>
      </template>
    </section>
  </section>
</template>
