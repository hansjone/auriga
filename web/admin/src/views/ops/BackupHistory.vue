<script setup lang="ts">
import { useMemberNames } from '../../admin/useMemberNames';
/* global HTMLInputElement, Event */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ElButton } from 'element-plus';
import { useAdminI18n } from '../../admin/messages';
import type { OpsBackups } from '../../admin/opsRuntimeApi';
import { sha256FromReader } from '../../admin/resourceHash';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import {
  auditLabel,
  backupLabel,
  coverageLabel,
  localTime,
  reasonLabel,
} from './backupLabels';

const props = defineProps<{
  items: OpsBackups['items'];
  audit: NonNullable<OpsBackups['audit']>;
  canReadMembers?: boolean;
  canWrite: boolean;
  canDownload: boolean;
  disabled: boolean;
}>();
const emit = defineEmits<{
  download: [id: string];
  remove: [id: string];
  checking: [busy: boolean];
}>();
type Item = OpsBackups['items'][number];
const { t, locale } = useAdminI18n();
function pageFor<T>(source: () => T[]) {
  const page = ref(1),
    size = ref(10);
  const rows = computed(() => source().slice().reverse());
  const total = computed(() => rows.value.length);
  const last = computed(() => Math.max(1, Math.ceil(total.value / size.value)));
  watch(last, (limit) => {
    page.value = Math.min(page.value, limit);
  });
  const entries = computed(() =>
    rows.value.slice((page.value - 1) * size.value, page.value * size.value),
  );
  const paging = computed(() => ({
    canPrevious: page.value > 1,
    canNext: page.value < last.value,
    total: total.value,
    page: page.value,
    pageSize: size.value,
    itemCount: entries.value.length,
    previousLabel: t('previous'),
    pageSizeLabel: t('pageSize'),
    nextLabel: t('next'),
    loading: props.disabled,
    showPageSize: total.value > 10,
  }));
  function move(step: number) {
    if (!props.disabled)
      page.value = Math.max(1, Math.min(last.value, page.value + step));
  }
  function resize(n: number) {
    if (!props.disabled) {
      size.value = n;
      page.value = 1;
    }
  }
  return { entries, paging, move, resize };
}
const {
  entries: jobs,
  paging: jobsPage,
  move: moveJobs,
  resize: resizeJobs,
} = pageFor(() => props.items);
const {
  entries: events,
  paging: eventsPage,
  move: moveEvents,
  resize: resizeEvents,
} = pageFor(() => props.audit);
const memberName = useMemberNames(() =>
  props.canReadMembers ? events.value.map((record) => record.actor) : [],
);
const auditText = (code?: string) => {
  const key = auditLabel(code);
  return key ? t(key) : code || '—';
};
const reasonText = (reason: string) => {
  const key = reasonLabel(reason);
  return key ? t(key) : reason;
};
const ready = (item: Item) =>
  item.status === 'succeeded' && !item.deleteRequestedAt && !item.cancelPending;
function canVerify(item: Item) {
  return (
    ready(item) &&
    props.canDownload &&
    /^[a-f\d]{64}$/i.test(item.sha256 || '') &&
    typeof item.sizeBytes === 'number' &&
    Number.isSafeInteger(item.sizeBytes) &&
    item.sizeBytes > 0
  );
}
const fileInput = ref<HTMLInputElement>();
const chosen = ref('');
const selecting = ref(false);
const feedback = ref<{
  id: string;
  name: string;
  message: string;
  progress?: number;
}>();
const reading = computed(() => feedback.value?.message === 'opsLocalReading');
let generation = 0;
function resetCheck() {
  generation++;
  selecting.value = false;
  chosen.value = '';
  feedback.value = undefined;
}
watch(
  () => selecting.value || reading.value,
  (on) => emit('checking', on),
  { flush: 'sync' },
);
watch(
  () => {
    const item = jobs.value.find((job) => job.id === chosen.value);
    return item && canVerify(item)
      ? JSON.stringify([item.id, item.sha256, item.sizeBytes])
      : '';
  },
  (_, previous) => {
    if (previous) resetCheck();
  },
  { flush: 'sync' },
);
onBeforeUnmount(() => {
  resetCheck();
  emit('checking', false);
});
function selectFile(item: Item) {
  if (!canVerify(item) || props.disabled || !fileInput.value) return;
  resetCheck();
  chosen.value = item.id;
  selecting.value = true;
  fileInput.value.value = '';
  fileInput.value.click();
}
async function verifyFile(event: Event) {
  selecting.value = false;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  const item = jobs.value.find((row) => row.id === chosen.value);
  if (!file || !item || !canVerify(item) || props.disabled) return;
  const id = item.id,
    expected = item.sha256!.toLowerCase();
  const run = ++generation;
  const show = (message: string, progress?: number) => {
    if (generation === run)
      feedback.value = { id, name: file.name, message, progress };
  };
  if (file.size !== item.sizeBytes) {
    show('opsLocalSize');
    return;
  }
  show('opsLocalReading', 0);
  try {
    const digest = await sha256FromReader(
      file.size,
      async (start, end) => {
        if (generation !== run) throw new Error('cancelled');
        return file.slice(start, end).arrayBuffer();
      },
      (n) => show('opsLocalReading', n),
    );
    show(digest === expected ? 'opsLocalMatch' : 'opsLocalMismatch');
  } catch {
    show('opsLocalFailed');
  }
}
</script>

<template>
  <section class="details backup-history" data-testid="backup-history">
    <h2>{{ t('opsArchiveList') }}</h2>
    <template v-if="canDownload && jobs.some(canVerify)">
      <p class="muted">{{ t('opsLocalHelp') }}</p>
      <input
        ref="fileInput"
        type="file"
        :aria-label="t('opsLocalCheck')"
        hidden
        data-testid="verify-file"
        @change="verifyFile"
        @cancel="resetCheck"
      />
    </template>
    <p v-if="!jobs.length" class="muted">{{ t('empty') }}</p>
    <ol v-else class="record-list">
      <li v-for="job in jobs" :key="job.id" class="backup-row">
        <div class="record-heading">
          <strong
            :class="{ error: job.status === 'failed' || job.cancelPending }"
            >{{ t(backupLabel(job)) }}</strong
          >
          <time :title="job.createdAt" :datetime="job.createdAt">{{
            localTime(job.createdAt, locale)
          }}</time>
          <span v-if="typeof job.sizeBytes === 'number'"
            >{{ t('opsBytes') }} ·
            {{ job.sizeBytes.toLocaleString(locale) }}</span
          >
        </div>
        <div class="coverage">
          <span>{{ t('opsCoverage') }}</span>
          <span
            >{{ job.databases?.join(', ') || t(coverageLabel(job))
            }}{{ job.includesRoles ? ' + ' + t('opsRoles') : '' }}</span
          >
          <span v-if="job.skippedDatabases?.length"
            >{{ t('opsSkippedDatabases') }}:
            {{ job.skippedDatabases.join(', ') }}</span
          >
        </div>
        <div class="meta">
          <span>{{ t('opsJobId') }}</span
          ><AdminCopyableId :value="job.id" />
        </div>
        <div v-if="job.sha256" class="meta">
          <span>SHA-256</span><AdminCopyableId :value="job.sha256" />
        </div>
        <p v-if="job.reason" class="error">
          {{ t('error') }} · {{ reasonText(job.reason) }}
        </p>
        <div v-if="ready(job) && (canDownload || canWrite)" class="actions">
          <ElButton
            v-if="canDownload"
            :disabled="disabled"
            @click="emit('download', job.id)"
            >{{ t('backupDownload') }}</ElButton
          >
          <ElButton
            v-if="canVerify(job)"
            :disabled="disabled"
            @click="selectFile(job)"
            >{{ t('opsLocalCheck') }}</ElButton
          >
          <ElButton
            v-if="(selecting || reading) && chosen === job.id"
            @click="resetCheck"
            >{{ t('opsLocalCancel') }}</ElButton
          >
          <ElButton
            v-if="canWrite"
            type="danger"
            text
            :disabled="disabled"
            @click="emit('remove', job.id)"
            >{{ t('opsDelete') }}</ElButton
          >
        </div>
        <div
          v-if="feedback?.id === job.id"
          data-testid="verify-feedback"
          :role="
            reading || feedback.message === 'opsLocalMatch' ? 'status' : 'alert'
          "
          :class="{ error: !reading && feedback.message !== 'opsLocalMatch' }"
        >
          {{
            t(feedback.message, {
              name: feedback.name,
              percent: String(feedback.progress ?? 0),
            })
          }}
          <progress
            v-if="reading"
            max="100"
            :value="feedback.progress"
            :aria-label="t('opsLocalCheck')"
          />
        </div>
      </li>
    </ol>
    <AdminPagination
      v-if="jobsPage.total > 10"
      v-bind="jobsPage"
      @previous="moveJobs(-1)"
      @next="moveJobs(1)"
      @update:page-size="resizeJobs"
    />
  </section>
  <section class="details backup-history" data-testid="backup-audit">
    <h2>{{ t('opsAudit') }}</h2>
    <p v-if="!events.length" class="muted">{{ t('empty') }}</p>
    <ol v-else class="record-list">
      <li
        v-for="(record, index) in events"
        :key="
          [
            record.at,
            record.backupId,
            record.action,
            record.result,
            index,
          ].join('/')
        "
        class="backup-row"
      >
        <div class="record-heading">
          <strong
            >{{ auditText(record.action) }} ·
            <span :class="{ error: record.result === 'failed' }">{{
              auditText(record.result)
            }}</span></strong
          >
          <time :datetime="record.at" :title="record.at">{{
            localTime(record.at, locale)
          }}</time>
          <span
            v-if="
              record.action === 'download' &&
              record.result !== 'started' &&
              typeof record.bytes === 'number'
            "
            >{{ t('opsBytes') }} ·
            {{ record.bytes.toLocaleString(locale) }}</span
          >
        </div>
        <div v-if="record.backupId" class="meta">
          <span>{{ t('opsJobId') }}</span
          ><AdminCopyableId :value="record.backupId" />
        </div>
        <div class="meta">
          <span>{{ t('opsActor') }}</span
          ><span :title="record.actor">{{
            memberName(record.actor) || record.actor || '—'
          }}</span>
        </div>
      </li>
    </ol>
    <AdminPagination
      v-if="eventsPage.total > 10"
      v-bind="eventsPage"
      @previous="moveEvents(-1)"
      @next="moveEvents(1)"
      @update:page-size="resizeEvents"
    />
  </section>
</template>
<style scoped>
.backup-history {
  min-width: 0;
  overflow-wrap: anywhere;
}
.record-list {
  margin: 0.8rem 0 0;
  padding: 0;
  list-style: none;
}
.backup-row {
  border-top: 1px solid var(--auriga-border);
  padding: 1rem 0;
  display: grid;
  gap: 0.65rem;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.record-heading,
.coverage,
.meta {
  display: flex;
  gap: 0.4rem 0.85rem;
  align-items: baseline;
  flex-wrap: wrap;
  min-width: 0;
}
.record-heading time,
.meta > span:first-child,
.coverage > span:first-child {
  color: var(--auriga-muted);
  font-size: 0.9rem;
}
.meta > span:first-child {
  min-width: 4.8rem;
}
.meta code {
  font-size: 0.84rem;
}
.meta :deep(.admin-copyable-id) {
  max-width: 100%;
  min-width: 0;
}
.meta :deep(code) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.backup-row p {
  margin: 0;
}
.backup-row .actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.backup-row progress {
  display: block;
  width: min(24rem, 100%);
  margin-top: 0.5rem;
}
</style>
