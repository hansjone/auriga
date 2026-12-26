<script setup lang="ts">
import type { Usage } from '../../admin/relayApi';
import {
  formatMicros,
  unknownUsage,
  useModelUsageI18n,
} from './modelUsageState';
import { shortId } from './relayFormat';
defineProps<{
  rows: Usage[];
  memberName?: (accountId: string) => string;
}>();
const { t } = useModelUsageI18n();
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
            {{ shortId(row.requestId) }}
          </td>
          <td :title="row.accountId">
            {{ memberName ? memberName(row.accountId) : row.accountId }}
          </td>
          <td>{{ row.modelId || t('unknown') }}</td>
          <td>
            {{ t(row.outcome === 'failed' ? 'failedState' : row.outcome) }}
          </td>
          <td>{{ t(row.usageQuality) }}</td>
          <td>{{ tokens(row, row.inputTokens) }}</td>
          <td>{{ tokens(row, row.outputTokens) }}</td>
          <td>
            {{
              unknownUsage(row)
                ? t('unknown')
                : (formatMicros(row.costMicros) ?? t('unknown'))
            }}
            {{ row.currency }}
          </td>
          <td>
            {{ formatMicros(row.frozenMicros) ?? t('unknown') }}
            {{ row.currency }}
          </td>
          <td>
            {{
              Number.isSafeInteger(row.frozenTokens) && row.frozenTokens >= 0
                ? row.frozenTokens
                : t('unknown')
            }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
