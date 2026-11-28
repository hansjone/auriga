<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import type { StatusBucket } from './loadOverview';
import StatusDistribution from './StatusDistribution.vue';

const props = defineProps<{
  title: string;
  value?: number | string;
  hint?: string;
  to: string;
  loading?: boolean;
  error?: string;
  iconPath: string;
  buckets?: StatusBucket[];
  bucketLabel?: (key: string) => string;
}>();

const display = computed(() =>
  props.error
    ? undefined
    : props.loading
      ? undefined
      : props.value === undefined
        ? '—'
        : props.value,
);
</script>

<template>
  <RouterLink
    class="metric-card"
    :to="to"
    :aria-busy="loading || undefined"
    :aria-disabled="!!error || undefined"
  >
    <div class="metric-card__top">
      <span class="metric-card__title">{{ title }}</span>
      <svg
        class="metric-card__icon"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path :d="iconPath" />
      </svg>
    </div>
    <p v-if="error" class="metric-card__error" role="alert">{{ error }}</p>
    <p v-else-if="loading" class="metric-card__loading" role="status">…</p>
    <strong v-else class="metric-card__value">{{ display }}</strong>
    <StatusDistribution
      v-if="!error && !loading && buckets?.length"
      :buckets="buckets"
      :label="bucketLabel"
      compact
    />
    <p v-else-if="hint && !error" class="metric-card__hint">{{ hint }}</p>
    <span class="metric-card__go" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path d="M9 18l6-6-6-6" />
      </svg>
    </span>
  </RouterLink>
</template>
