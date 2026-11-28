<script setup lang="ts">
import { computed } from 'vue';
import type { StatusBucket } from './loadOverview';

const props = defineProps<{
  buckets: StatusBucket[];
  label?: (key: string) => string;
  compact?: boolean;
}>();

const total = computed(() =>
  props.buckets.reduce((sum, bucket) => sum + bucket.count, 0),
);
</script>

<template>
  <div class="status-dist" :class="{ 'is-compact': compact }">
    <div v-if="total > 0" class="status-dist__bar" aria-hidden="true">
      <span
        v-for="bucket in buckets"
        :key="bucket.key"
        class="status-dist__seg"
        :data-tone="bucket.tone || 'muted'"
        :style="{ flexGrow: bucket.count }"
      />
    </div>
    <ul class="status-dist__list">
      <li v-for="bucket in buckets" :key="bucket.key">
        <span class="status-dist__dot" :data-tone="bucket.tone || 'muted'" />
        <span>{{ label ? label(bucket.key) : bucket.key }}</span>
        <strong>{{ bucket.count }}</strong>
      </li>
    </ul>
  </div>
</template>
