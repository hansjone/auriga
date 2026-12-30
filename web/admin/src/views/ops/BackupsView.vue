<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElButton, ElInput, ElCheckbox } from 'element-plus';
import { opsRuntimeApi, type OpsBackups } from '../../admin/opsRuntimeApi';
import { browserUuid } from '../../admin/browserUuid';
import { useOpsRuntime, staleReport } from '../../admin/useOpsRuntime';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import { useAdminI18n } from '../../admin/messages';
import OpsSetupHelp from './OpsSetupHelp.vue';
import BackupHistory from './BackupHistory.vue';
import { backupLabel, localTime } from './backupLabels';
import '../../admin/management.css';
const { t, locale } = useAdminI18n();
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
  follow,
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
const checkingTask = ref(false);
// Only the read following a new trigger can put this task in its initial check.
watch(busy, (active) => {
  if (!active) checkingTask.value = false;
});
const lastRemoval = ref('');
const removalStatus = computed(() => {
  const target = value.value?.items.find(
    (item) => item.id === lastRemoval.value,
  );
  // The list is authoritative for visibility, not for physical file disposal.
  if (!target) return 'opsRemovalUnlisted';
  return target.deleteRequestedAt ? 'opsDeletePending' : 'opsRemovalAccepted';
});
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

const canWrite = computed(() =>
  permissions.value.includes('ops.backups.write'),
);
const disabled = computed(
  () => busy.value || !!pending.value || uncertain.value,
);
const checking = ref(false);
const saved = ref<OpsBackups['plan']>();
const now = ref(Date.now());
const outdated = computed(() =>
  staleReport(value.value?.worker?.reportedAt || '', now.value),
);
function matches(plan: OpsBackups['plan']) {
  const same = (raw: string, number: number) =>
    /^\d+$/.test(raw) && Number(raw) === number;
  return (
    enabled.value === plan.enabled &&
    same(interval.value, plan.intervalHours) &&
    same(retentionCount.value, plan.retentionCount ?? 7) &&
    same(retentionDays.value, plan.retentionDays ?? 30) &&
    same(minFreeMiB.value, plan.minFreeMiB ?? 1024) &&
    same(minimumSuccesses.value, plan.minimumSuccesses ?? 1)
  );
}
const dirty = computed(() => !!saved.value && !matches(saved.value));
const conflict = computed(
  () =>
    !!saved.value &&
    !!value.value &&
    saved.value.revision !== value.value.plan.revision,
);
function resetPlan() {
  const current = value.value;
  if (!current) return;
  invalid.value = '';
  saved.value = current.plan;
  enabled.value = current.plan.enabled;
  interval.value = String(current.plan.intervalHours);
  retentionCount.value = String(current.plan.retentionCount ?? 7);
  retentionDays.value = String(current.plan.retentionDays ?? 30);
  minFreeMiB.value = String(current.plan.minFreeMiB ?? 1024);
  minimumSuccesses.value = String(current.plan.minimumSuccesses ?? 1);
}
watch(
  [
    enabled,
    interval,
    retentionCount,
    retentionDays,
    minFreeMiB,
    minimumSuccesses,
  ],
  () => {
    invalid.value = '';
  },
);
watch(value, (current) => {
  if (current && (!dirty.value || !canWrite.value || matches(current.plan)))
    resetPlan();
});
watch(error, (problem) => {
  if (problem) {
    if (!value.value) saved.value = undefined;
    else if (!canWrite.value) resetPlan();
    invalid.value = '';
    clearDownload();
  }
});
const waiting = computed(
  () =>
    blocked.value || value.value?.items.some((job) => !!job.deleteRequestedAt),
);
const remaining = ref(30);
const polling = computed(
  () =>
    waiting.value &&
    remaining.value > 0 &&
    !!value.value?.worker?.reportedAt &&
    !outdated.value &&
    !conflict.value &&
    !dirty.value &&
    !uncertain.value &&
    !pending.value &&
    !checking.value,
);
watch(waiting, (active) => {
  if (!active) remaining.value = 30;
});
let ticker: ReturnType<typeof globalThis.setInterval>;
let feedbackRevision = 0;
function clearDownload() {
  feedbackRevision++;
  downloadFeedback.value = '';
}
function refreshStatus() {
  if (busy.value || pending.value) return;
  clearDownload();
  remaining.value = 30;
  return load();
}
function startFollowing() {
  void load();
  ticker = globalThis.setInterval(() => {
    now.value = Date.now();
    if (polling.value && !busy.value && !globalThis.document.hidden) {
      remaining.value--;
      void follow();
    }
  }, 6000);
}
onBeforeUnmount(() => {
  globalThis.clearInterval(ticker);
  clearDownload();
});
function askPlan() {
  if (!value.value || conflict.value || !dirty.value) return;
  clearDownload();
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
  for (const input of [
    interval,
    retentionCount,
    retentionDays,
    minimumSuccesses,
    minFreeMiB,
  ])
    input.value = String(Number(input.value));
  if (matches(value.value.plan)) return;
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
  clearDownload();
  const key = browserUuid();
  const warning = staleReport(reportedAt) ? t('opsBackupStale') + ' ' : '';
  ask(warning + t('opsBackupConfirm'), 'ops.backups.write', async (signal) => {
    lastRequest.value = '';
    downloadFeedback.value = '';
    const task = await opsRuntimeApi.trigger(key, signal);
    if (!signal.aborted) {
      lastRequest.value = task.id;
      checkingTask.value = true;
    }
  });
}
function download(id: string) {
  clearDownload();
  const current = feedbackRevision;
  ask(
    t('opsDownloadConfirm') + ' ' + id,
    'ops.backups.download',
    async (signal) => {
      await opsRuntimeApi.download(id, signal, () => {
        if (current === feedbackRevision)
          downloadFeedback.value = t('opsDownloadFailed');
      });
      if (
        !signal.aborted &&
        current === feedbackRevision &&
        !downloadFeedback.value
      )
        downloadFeedback.value = t('opsDownloadSubmitted');
    },
  );
}
function remove(id: string) {
  clearDownload();
  const other = value.value?.items.some(
    (x) =>
      x.id !== id &&
      x.status === 'succeeded' &&
      !x.deleteRequestedAt &&
      !x.cancelPending,
  );
  const warning = other ? '' : t('opsLastCopy') + ' ';
  ask(
    warning + t('opsDeleteConfirm') + ' ' + id,
    'ops.backups.write',
    async (signal) => {
      await opsRuntimeApi.remove(id, signal);
      if (signal.aborted) return;
      lastRemoval.value = id;
      if (lastRequest.value === id) lastRequest.value = '';
    },
  );
}
onMounted(startFollowing);
</script>
<template>
  <section class="management">
    <div class="head">
      <h1>{{ t('opsBackups') }}</h1>
      <div class="actions">
        <ElButton :disabled="busy || !!pending" @click="refreshStatus">{{
          t('refresh')
        }}</ElButton>
        <ElButton
          v-if="value"
          data-testid="trigger-backup"
          type="primary"
          :disabled="
            !value?.worker?.reportedAt || blocked || disabled || !canWrite
          "
          @click="trigger"
          >{{ t('opsBackupNow') }}</ElButton
        >
      </div>
    </div>
    <p v-if="busy && !value" role="status">{{ t('loading') }}</p>
    <p v-if="error" role="alert" class="error">
      {{ error }}
    </p>
    <OpsSetupHelp v-if="setupRequired" kind="backups" />
    <p v-if="uncertain && !busy" role="status">{{ t('opsCheckResult') }}</p>
    <p v-if="notice && !downloadFeedback" role="status">
      {{ value && !uncertain ? t('opsReadBack') : notice }}
    </p>
    <p v-if="invalid" role="alert" class="error">{{ invalid }}</p>
    <p
      v-if="downloadFeedback"
      data-testid="download-feedback"
      :role="downloadFeedback === t('opsDownloadFailed') ? 'alert' : 'status'"
      :class="{ error: downloadFeedback === t('opsDownloadFailed') }"
    >
      {{ downloadFeedback }}
    </p>
    <template v-if="value">
      <section class="details backup-overview">
        <p v-if="!value.worker?.reportedAt" role="status">
          {{ t('opsWorkerMissing') }}
        </p>
        <template v-else>
          <p>
            {{ t('lastUpdated') }} ·
            <time
              :title="value.worker.reportedAt"
              :datetime="value.worker.reportedAt"
              >{{ localTime(value.worker.reportedAt, locale) }}</time
            >
          </p>
          <p v-if="outdated" role="status" class="error">
            {{ t('opsReportOld') }}
          </p>
        </template>
        <p>
          {{ t('opsNext') }} ·
          <time v-if="value.plan.enabled" :title="value.plan.nextAt">{{
            localTime(value.plan.nextAt, locale)
          }}</time
          ><span v-else>{{ t('opsNoPlan') }}</span>
        </p>
        <p v-if="lastRequest" role="status" data-testid="current-backup">
          {{ t('opsBackupCurrent') }} · {{ lastRequest }} ·
          {{
            latestTask
              ? t(backupLabel(latestTask))
              : checkingTask
                ? t('opsBackupChecking')
                : t('opsBackupUnlisted')
          }}
        </p>
        <p v-if="lastRemoval" role="status" data-testid="latest-removal">
          {{ t('opsLastRemoval') }} · {{ lastRemoval }} · {{ t(removalStatus) }}
        </p>
        <p v-if="waiting" role="status" data-testid="backup-progress">
          {{ t(polling ? 'opsPoll' : 'opsPollPaused') }}
        </p>
        <p
          v-for="alert in value.alerts || []"
          :key="alert"
          role="alert"
          class="error"
        >
          {{ t('opsStorageAlert') }} {{ alert }}
        </p>
      </section>
      <BackupHistory
        :can-read-members="permissions.includes('org.members.read')"
        :items="value.items"
        :audit="value.audit || []"
        :can-download="canDownload"
        :can-write="canWrite"
        :disabled="disabled"
        @download="download"
        @remove="remove"
        @checking="checking = $event"
      />
      <section class="details backup-plan">
        <h2>{{ t('opsBackupPlan') }}</h2>
        <p class="muted">
          {{ t('opsRetentionFloor', { count: Number(minimumSuccesses) || 1 }) }}
        </p>
        <div class="plan-fields">
          <ElCheckbox v-model="enabled" :disabled="disabled || !canWrite">{{
            t('opsPlanEnabled')
          }}</ElCheckbox>
          <label
            >{{ t('opsInterval')
            }}<ElInput
              v-model="interval"
              data-testid="backup-interval"
              :disabled="disabled || !canWrite"
          /></label>

          <label
            >{{ t('opsMinimumSuccesses')
            }}<ElInput
              v-model="minimumSuccesses"
              data-testid="minimum-successes"
              :disabled="disabled || !canWrite"
          /></label>
          <label
            >{{ t('opsRetentionCount')
            }}<ElInput
              v-model="retentionCount"
              data-testid="retention-count"
              :disabled="disabled || !canWrite"
          /></label>
          <label
            >{{ t('opsRetentionDays')
            }}<ElInput
              v-model="retentionDays"
              data-testid="retention-days"
              :disabled="disabled || !canWrite"
          /></label>
          <label
            >{{ t('opsFreeMiB')
            }}<ElInput
              v-model="minFreeMiB"
              data-testid="min-free-mib"
              :disabled="disabled || !canWrite"
          /></label>
        </div>
        <p
          v-if="(dirty || conflict) && canWrite"
          :role="conflict ? 'alert' : 'status'"
        >
          {{ t(conflict ? 'opsPlanChanged' : 'opsUnsavedPlan') }}
        </p>
        <div class="actions">
          <ElButton
            data-testid="save-backup-plan"
            :disabled="disabled || !canWrite || conflict || !dirty"
            @click="askPlan"
            >{{ t('save') }}</ElButton
          >
          <ElButton
            v-if="(dirty || conflict) && canWrite"
            :disabled="disabled"
            @click="resetPlan"
            >{{ t('opsResetPlan') }}</ElButton
          >
        </div>
      </section>
    </template>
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
<style scoped>
.backup-overview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1.5rem;
  overflow-wrap: anywhere;
}
.backup-overview p {
  margin: 0;
}
.backup-overview [role] {
  flex-basis: 100%;
}
.plan-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
  gap: 1rem;
  align-items: end;
  margin-bottom: 1rem;
}
.plan-fields label {
  min-width: 0;
  display: grid;
  gap: 0.4rem;
}
.plan-fields :deep(.el-checkbox) {
  margin-right: 0;
}
</style>
