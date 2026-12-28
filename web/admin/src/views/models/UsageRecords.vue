<script setup lang="ts">
import { shallowRef, watch } from 'vue';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import AdminDetailDrawer from '../../admin/ui/AdminDetailDrawer.vue';
import type { Usage } from '../../admin/relayApi';
import {
  formatMicros,
  unknownUsage,
  useModelUsageI18n,
} from './modelUsageState';
import { shortId } from './relayFormat';
import { hasPlaceholderVersion } from './poolPrice';
const props = defineProps<{
  rows: Usage[];
  memberName?: (accountId: string) => string;
}>();
const { t } = useModelUsageI18n();
const selected = shallowRef<Usage>();
watch(
  () => props.rows,
  () => {
    selected.value = undefined;
  },
);
const outcomeLabel = (row: Usage) =>
  t(
    row.outcome === 'failed'
      ? 'failedState'
      : row.outcome === 'unknown'
        ? 'unknownOutcome'
        : row.outcome,
  );
const cost = (row: Usage) =>
  unknownUsage(row)
    ? t('unknown')
    : (formatMicros(row.costMicros) ?? t('unknown'));
const reserved = (row: Usage) =>
  Number.isSafeInteger(row.frozenTokens) && row.frozenTokens >= 0
    ? row.frozenTokens
    : t('unknown');
function utcTime(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toISOString().slice(0, 19).replace('T', ' ')
    : t('unknown');
}
const tokens = (row: Usage, value: number | null) =>
  unknownUsage(row) ||
  value === null ||
  !Number.isSafeInteger(value) ||
  value < 0
    ? t('unknown')
    : value;
</script>

<template>
  <p v-if="!rows.length">{{ t('empty') }}</p>
  <div v-else class="usage-table">
    <table>
      <thead>
        <tr>
          <th
            v-for="label in [
              'time',
              'request',
              'subject',
              'model',
              'outcome',
              'quality',
              'input',
              'output',
              'amount',
              'frozen',
              'reservation',
            ]"
            :key="label"
            scope="col"
          >
            {{ t(label) }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.accountId + row.requestId">
          <td :title="row.createdAt">{{ utcTime(row.createdAt) }}</td>
          <td class="relay-mono" :title="row.requestId">
            <button
              class="usage-request"
              type="button"
              :aria-label="t('inspect', { id: row.requestId })"
              aria-haspopup="dialog"
              @click="selected = row"
            >
              {{ shortId(row.requestId) }}
            </button>
          </td>
          <td :title="row.accountId">
            {{ memberName ? memberName(row.accountId) : row.accountId }}
          </td>
          <td>{{ row.modelId || t('unknown') }}</td>
          <td>
            {{ outcomeLabel(row) }}
          </td>
          <td>{{ t(row.usageQuality) }}</td>
          <td>{{ tokens(row, row.inputTokens) }}</td>
          <td>{{ tokens(row, row.outputTokens) }}</td>
          <td>
            {{ cost(row) }} {{ row.currency }}
            <small v-if="hasPlaceholderVersion(row)" class="relay-badge">{{
              t('placeholderRate')
            }}</small>
          </td>
          <td>
            {{ formatMicros(row.frozenMicros) ?? t('unknown') }}
            {{ row.currency }}
          </td>
          <td>
            {{ reserved(row) }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <AdminDetailDrawer
    :open="!!selected"
    :title="t('details')"
    @close="selected = undefined"
  >
    <template v-if="selected">
      <dl class="usage-facts">
        <dt>{{ t('request') }}</dt>
        <dd>
          <AdminCopyableId
            :value="selected.requestId"
            :copy-label="t('copyRequest')"
          />
        </dd>
        <dt>{{ t('outcome') }}</dt>
        <dd>{{ outcomeLabel(selected) }}</dd>
        <dt>{{ t('recorded') }}</dt>
        <dd>
          <time :datetime="selected.createdAt">{{ selected.createdAt }}</time>
        </dd>
        <dt>{{ t('subject') }}</dt>
        <dd>
          {{ memberName ? memberName(selected.accountId) : selected.accountId }}
        </dd>
        <dt>{{ t('model') }}</dt>
        <dd>{{ selected.modelId || t('unknown') }}</dd>
        <dt>{{ t('quality') }}</dt>
        <dd>{{ t(selected.usageQuality) }}</dd>
        <dt>{{ t('tokens') }}</dt>
        <dd>
          {{ tokens(selected, selected.inputTokens) }} /
          {{ tokens(selected, selected.outputTokens) }}
        </dd>
        <dt>{{ t('cost') }}</dt>
        <dd>{{ cost(selected) }} {{ selected.currency }}</dd>
        <dt>{{ t('frozen') }}</dt>
        <dd>
          {{ formatMicros(selected.frozenMicros) ?? t('unknown') }}
          {{ selected.currency }}
        </dd>
        <dt>{{ t('reservation') }}</dt>
        <dd>{{ reserved(selected) }}</dd>
        <dt>{{ t('rate') }}</dt>
        <dd>
          {{ selected.priceVersion || t('unknown') }}
          <p v-if="hasPlaceholderVersion(selected)">
            {{ t('placeholderRecord') }}
          </p>
        </dd>
        <dt>{{ t('dailyStart') }}</dt>
        <dd>{{ utcTime(selected.dayPeriodStart) }}</dd>
        <dt>{{ t('monthlyStart') }}</dt>
        <dd>{{ utcTime(selected.monthPeriodStart) }}</dd>
      </dl>
      <p v-if="selected.outcome === 'failed'" class="usage-failure-note">
        {{ t('failedHelp') }}
      </p>
      <p>{{ t('timing') }}</p>
    </template>
  </AdminDetailDrawer>
</template>
<style scoped>
.model-usage button.usage-request {
  color: var(--auriga-accent);
  padding: 0;
  border: none;
  background: transparent;
  height: auto;
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.usage-facts {
  display: grid;
  grid-template-columns: minmax(6rem, 34%) minmax(0, 1fr);
  gap: 12px;
  margin: 0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.usage-facts dt {
  color: var(--auriga-muted);
}
.usage-facts dd {
  margin: 0;
}
.usage-facts :deep(.admin-copyable-id) {
  flex-wrap: wrap;
}
.usage-facts :deep(.admin-copyable-id code) {
  white-space: normal;
  overflow-wrap: anywhere;
  user-select: all;
}
.usage-failure-note {
  background: var(--admin-soft);
  padding: 10px 12px;
  border-radius: 8px;
}
@media (max-width: 520px) {
  .usage-facts {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
  .usage-facts dd {
    margin-bottom: 8px;
  }
}
</style>
