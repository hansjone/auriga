<script setup lang="ts">
import type { Usage } from '../../admin/relayApi';
import { hasPlaceholderVersion } from './poolPrice';
import { computed } from 'vue';
import {
  formatMicros,
  summarizeUsage,
  useModelUsageI18n,
} from './modelUsageState';
const props = defineProps<{ rows: Usage[] }>();
const { t } = useModelUsageI18n();
const summary = computed(() => summarizeUsage(props.rows));
const placeholderCount = computed(
  () => props.rows.filter(hasPlaceholderVersion).length,
);
const knownTotal = computed(() => {
  const s = summary.value;
  const sum = s.inputTokens + s.outputTokens;
  if (
    !Number.isSafeInteger(sum) ||
    (s.requests > 0 &&
      s.missingInputTokens === s.requests &&
      s.missingOutputTokens === s.requests)
  )
    return null;
  return sum;
});
</script>

<template>
  <dl class="usage-summary">
    <div>
      <dt>{{ t('requests') }}</dt>
      <dd>{{ summary.requests }}</dd>
    </div>
    <div data-test="completed">
      <dt>{{ t('completed') }}</dt>
      <dd>{{ summary.completed }}</dd>
    </div>
    <div data-test="failed">
      <dt>{{ t('failed') }}</dt>
      <dd>{{ summary.failed }}</dd>
    </div>
    <div v-if="summary.cancelled" data-test="cancelled">
      <dt>{{ t('cancelled') }}</dt>
      <dd>{{ summary.cancelled }}</dd>
    </div>
    <div v-if="summary.unknownOutcome" data-test="outcome-unknown">
      <dt>{{ t('unknownOutcome') }}</dt>
      <dd>{{ summary.unknownOutcome }}</dd>
    </div>
    <div>
      <dt>{{ t('unknownCount') }}</dt>
      <dd>{{ summary.unknown }}</dd>
    </div>
    <div>
      <dt>{{ t('tokens') }}</dt>
      <dd>
        <span data-test="input-total"
          >{{
            (summary.requests === 0 ||
              summary.missingInputTokens < summary.requests) &&
            Number.isSafeInteger(summary.inputTokens)
              ? summary.inputTokens
              : t('unknown')
          }}<small v-if="summary.missingInputTokens">
            ({{ t('partial') }})</small
          ></span
        >
        /
        <span data-test="output-total"
          >{{
            (summary.requests === 0 ||
              summary.missingOutputTokens < summary.requests) &&
            Number.isSafeInteger(summary.outputTokens)
              ? summary.outputTokens
              : t('unknown')
          }}<small v-if="summary.missingOutputTokens">
            ({{ t('partial') }})</small
          ></span
        >
      </dd>
    </div>
    <div>
      <dt>{{ t('knownTotal') }}</dt>
      <dd data-test="token-total">
        {{ knownTotal ?? t('unknown')
        }}<small
          v-if="
            knownTotal !== null &&
            (summary.missingInputTokens || summary.missingOutputTokens)
          "
        >
          ({{ t('partial') }})</small
        >
      </dd>
    </div>
    <template v-for="money in summary.money" :key="money.currency">
      <div>
        <dt>{{ t('cost') }} · {{ money.currency }}</dt>
        <dd>
          {{
            money.missing ===
            rows.filter((row) => row.currency === money.currency).length
              ? t('unknown')
              : (formatMicros(money.costMicros) ?? t('unknown'))
          }}
          <span v-if="money.missing">({{ t('partial') }})</span>
        </dd>
      </div>
      <div>
        <dt>{{ t('frozen') }} · {{ money.currency }}</dt>
        <dd>{{ formatMicros(money.frozenMicros) ?? t('unknown') }}</dd>
      </div>
    </template>
  </dl>
  <p v-if="placeholderCount" role="status" data-test="placeholder-summary">
    <strong>{{ t('placeholderSummary', { n: placeholderCount }) }}</strong>
  </p>
  <p>{{ t('budgetNote') }}</p>
</template>
