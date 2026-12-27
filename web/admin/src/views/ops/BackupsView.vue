<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  ElButton,
  ElInput,
  ElCheckbox,
  ElTable,
  ElTableColumn,
} from 'element-plus';
import { opsRuntimeApi } from '../../admin/opsRuntimeApi';
import { useOpsRuntime, staleReport } from '../../admin/useOpsRuntime';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import { useAdminI18n } from '../../admin/messages';
import OpsSetupHelp from './OpsSetupHelp.vue';
import '../../admin/management.css';
const { t } = useAdminI18n();
function backupStatus(status: string) {
  switch (status) {
    case 'queued':
      return t('opsBackupQueued');
    case 'running':
      return t('opsBackupRunning');
    case 'succeeded':
      return t('opsBackupSucceeded');
    case 'failed':
      return t('opsBackupFailed');
    default:
      return status;
  }
}
const {
  value,
  permissions,
  busy,
  error,
  setupRequired,
  notice,
  uncertain,
  pending,
  load,
  ask,
  confirm,
} = useOpsRuntime('ops.backups.read', opsRuntimeApi.backups, t);
const enabled = ref(false),
  interval = ref('24'),
  invalid = ref('');
const retentionCount = ref('7'),
  retentionDays = ref('30'),
  minFreeMiB = ref('1024'),
  minimumSuccesses = ref('1');
const downloadFeedback = ref('');
const canDownload = computed(
  () => !!value.value && permissions.value.includes('ops.backups.download'),
);
const guideSections = computed(() =>
  canDownload.value ? ['Scope', 'Download', 'Restore'] : ['Scope', 'Restore'],
);
const lastRequest = ref('');
const latestTask = computed(() =>
  value.value?.items.find((item) => item.id === lastRequest.value),
);
const blocked = computed(() =>
  value.value?.items.some(
    (item) =>
      item.status === 'queued' ||
      item.status === 'running' ||
      item.cancelPending,
  ),
);

watch(value, (current) => {
  if (current) {
    enabled.value = current.plan.enabled;
    interval.value = String(current.plan.intervalHours);
    retentionCount.value = String(current.plan.retentionCount ?? 7);
    retentionDays.value = String(current.plan.retentionDays ?? 30);
    minFreeMiB.value = String(current.plan.minFreeMiB ?? 1024);
    minimumSuccesses.value = String(current.plan.minimumSuccesses ?? 1);
  }
});
function askPlan() {
  if (!value.value) return;
  if (
    !/^\d+$/.test(interval.value) ||
    Number(interval.value) < 1 ||
    Number(interval.value) > 720 ||
    Number(retentionDays.value) * 24 < Number(interval.value) ||
    Number(minimumSuccesses.value) > Number(retentionCount.value) ||
    ![
      [retentionCount.value, 1, 365],
      [minimumSuccesses.value, 1, 365],
      [retentionDays.value, 1, 3650],
      [minFreeMiB.value, 64, 1048576],
    ].every(
      ([value, min, max]) =>
        /^\d+$/.test(String(value)) &&
        Number(value) >= Number(min) &&
        Number(value) <= Number(max),
    )
  ) {
    invalid.value = t('opsPlanInvalid');
    return;
  }
  invalid.value = '';
  const plan = {
    enabled: enabled.value,
    intervalHours: Number(interval.value),
    revision: value.value.plan.revision,
    retentionCount: Number(retentionCount.value),
    retentionDays: Number(retentionDays.value),
    minFreeMiB: Number(minFreeMiB.value),
    minimumSuccesses: Number(minimumSuccesses.value),
  };
  ask(
    `${t('opsPlanConfirm')} ${t(enabled.value ? 'opsPlanEnabled' : 'opsPlanDisabled')} · ${t('opsInterval')}: ${plan.intervalHours}; ${t('opsRetentionCount')}: ${plan.retentionCount}; ${t('opsRetentionDays')}: ${plan.retentionDays}; ${t('opsFreeMiB')}: ${plan.minFreeMiB}; ${t('opsMinimumSuccesses')}: ${plan.minimumSuccesses}`,
    'ops.backups.write',
    (signal) => opsRuntimeApi.plan(plan, signal),
  );
}
function trigger() {
  const reportedAt = value.value?.worker?.reportedAt;
  if (!reportedAt || blocked.value) return;
  const key = globalThis.crypto.randomUUID();
  const warning = staleReport(reportedAt) ? t('opsBackupStale') + ' ' : '';
  ask(warning + t('opsBackupConfirm'), 'ops.backups.write', async (signal) => {
    lastRequest.value = '';
    downloadFeedback.value = '';
    const task = await opsRuntimeApi.trigger(key, signal);
    if (!signal.aborted) lastRequest.value = task.id;
  });
}
function download(id: string) {
  downloadFeedback.value = '';
  ask(t('opsDownloadConfirm'), 'ops.backups.download', async (signal) => {
    await opsRuntimeApi.download(id, signal, () => {
      downloadFeedback.value = t('opsDownloadFailed');
    });
    if (!signal.aborted && !downloadFeedback.value)
      downloadFeedback.value = t('opsDownloadSubmitted');
  });
}
function remove(id: string) {
  ask(t('opsDeleteConfirm') + ' ' + id, 'ops.backups.write', (signal) =>
    opsRuntimeApi.remove(id, signal),
  );
}
onMounted(load);
</script>
<template>
  <section class="management">
    <h1>{{ t('opsBackups') }}</h1>
    <ElButton :disabled="busy || !!pending" @click="load">{{
      t('refresh')
    }}</ElButton>
    <p v-if="busy" role="status">{{ t('loading') }}</p>
    <p v-if="error" role="alert" class="error">
      {{ error }}
    </p>
    <OpsSetupHelp v-if="setupRequired" kind="backups" />
    <p v-if="uncertain && !busy" role="status">{{ t('opsCheckResult') }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="invalid" role="alert" class="error">{{ invalid }}</p>
    <p
      v-if="downloadFeedback"
      data-testid="download-feedback"
      :role="downloadFeedback === t('opsDownloadFailed') ? 'alert' : 'status'"
      :class="{ error: downloadFeedback === t('opsDownloadFailed') }"
    >
      {{ downloadFeedback }}
    </p>
    <section v-if="value" class="details">
      <p v-if="lastRequest" role="status" data-testid="current-backup">
        {{ t('opsBackupCurrent') }} · {{ lastRequest }} ·
        {{
          latestTask ? backupStatus(latestTask.status) : t('opsBackupUnlisted')
        }}
      </p>
      <p v-if="blocked" role="status">{{ t('opsBackupInProgress') }}</p>
      <h2>{{ t('opsBackupPlan') }}</h2>
      <p class="muted">
        {{ t('opsRetentionFloor', { count: Number(minimumSuccesses) || 1 }) }}
      </p>
      <p v-if="!value.worker?.reportedAt" role="status">
        {{ t('opsWorkerMissing') }}
      </p>
      <template v-else
        ><p>{{ t('lastUpdated') }}: {{ value.worker.reportedAt }}</p>
        <p
          v-if="staleReport(value.worker.reportedAt)"
          role="status"
          class="error"
        >
          {{ t('opsReportOld') }}
        </p></template
      >
      <ElCheckbox
        v-model="enabled"
        :disabled="
          busy ||
          !!pending ||
          uncertain ||
          !permissions.includes('ops.backups.write')
        "
        >{{ t('opsPlanEnabled') }}</ElCheckbox
      >
      <label
        >{{ t('opsInterval')
        }}<ElInput
          v-model="interval"
          data-testid="backup-interval"
          :disabled="
            busy ||
            !!pending ||
            uncertain ||
            !permissions.includes('ops.backups.write')
          "
      /></label>
      <div class="label-row">
        <label
          >{{ t('opsMinimumSuccesses')
          }}<ElInput
            v-model="minimumSuccesses"
            data-testid="minimum-successes"
            :disabled="
              busy || !!pending || !permissions.includes('ops.backups.write')
            "
        /></label>
        <label
          >{{ t('opsRetentionCount')
          }}<ElInput
            v-model="retentionCount"
            data-testid="retention-count"
            :disabled="
              busy || !!pending || !permissions.includes('ops.backups.write')
            "
        /></label>
        <label
          >{{ t('opsRetentionDays')
          }}<ElInput
            v-model="retentionDays"
            data-testid="retention-days"
            :disabled="
              busy || !!pending || !permissions.includes('ops.backups.write')
            "
        /></label>
        <label
          >{{ t('opsFreeMiB')
          }}<ElInput
            v-model="minFreeMiB"
            data-testid="min-free-mib"
            :disabled="
              busy || !!pending || !permissions.includes('ops.backups.write')
            "
        /></label>
      </div>
      <p
        v-for="alert in value.alerts || []"
        :key="alert"
        role="alert"
        class="error"
      >
        {{ t('opsStorageAlert') }} {{ alert }}
      </p>
      <p>{{ t('opsNext') }}: {{ value.plan.nextAt || t('unknown') }}</p>
      <div class="actions">
        <ElButton
          data-testid="save-backup-plan"
          :disabled="
            busy ||
            !!pending ||
            uncertain ||
            !permissions.includes('ops.backups.write')
          "
          @click="askPlan"
          >{{ t('save') }}</ElButton
        ><ElButton
          data-testid="trigger-backup"
          :disabled="
            !value.worker?.reportedAt ||
            blocked ||
            busy ||
            !!pending ||
            uncertain ||
            !permissions.includes('ops.backups.write')
          "
          @click="trigger"
          >{{ t('opsBackupNow') }}</ElButton
        >
      </div>
      <ElTable
        :data="[...value.items].reverse().slice(0, 50)"
        :empty-text="t('empty')"
        ><ElTableColumn
          prop="createdAt"
          :label="t('opsCreated')"
        /><ElTableColumn prop="status" :label="t('status')"
          ><template #default="{ row }">{{
            backupStatus(row.status)
          }}</template></ElTableColumn
        ><ElTableColumn prop="sizeBytes" :label="t('opsBytes')" /><ElTableColumn
          prop="sha256"
          label="SHA-256"
        /><ElTableColumn prop="reason" :label="t('reasons')" /><ElTableColumn
          v-if="canDownload"
          :label="t('backupDownload')"
          ><template #default="{ row }"
            ><ElButton
              v-if="row.status === 'succeeded' && !row.deleteRequestedAt"
              :disabled="busy || !!pending || uncertain || !canDownload"
              @click="download(row.id)"
              >{{ t('backupDownload') }}</ElButton
            ></template
          ></ElTableColumn
        ><ElTableColumn :label="t('opsCoverage')"
          ><template #default="{ row }"
            >{{ row.databases?.join(', ') || t('opsLegacy') }}
            {{ row.includesRoles ? '+ roles' : '' }}
            <span v-if="row.skippedDatabases?.length"
              >{{ t('opsSkippedDatabases') }}:
              {{ row.skippedDatabases.join(', ') }}</span
            ></template
          ></ElTableColumn
        >
        <ElTableColumn :label="t('opsDelete')"
          ><template #default="{ row }"
            ><ElButton
              v-if="row.status === 'succeeded'"
              :disabled="
                busy ||
                !!pending ||
                uncertain ||
                !!row.deleteRequestedAt ||
                !permissions.includes('ops.backups.write')
              "
              @click="remove(row.id)"
              >{{ t('opsDelete') }}</ElButton
            ></template
          ></ElTableColumn
        >
      </ElTable>
      <h2>{{ t('opsAudit') }}</h2>
      <ElTable
        :data="[...(value.audit || [])].reverse().slice(0, 50)"
        :empty-text="t('empty')"
        ><ElTableColumn prop="at" :label="t('opsCreated')" /><ElTableColumn
          prop="actor"
          :label="t('name')" /><ElTableColumn
          prop="backupId"
          :label="t('opsBackupPlan')" /><ElTableColumn
          prop="action"
          :label="t('opsAudit')" /><ElTableColumn
          prop="result"
          :label="t('status')" /><ElTableColumn
          prop="bytes"
          :label="t('opsBytes')"
      /></ElTable>
    </section>
    <ActionConfirm
      :message="pending?.message"
      :busy="busy"
      @confirm="confirm"
      @cancel="!busy && (pending = undefined)"
    />
    <section v-for="part in guideSections" :key="part" class="details">
      <h2>{{ t(`backup${part}`) }}</h2>
      <p>{{ t(`backup${part}Text`) }}</p>
    </section>
  </section>
</template>
