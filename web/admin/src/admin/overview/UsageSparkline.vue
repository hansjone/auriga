<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  days: { day: string; requests: number }[];
}>();

const path = computed(() => {
  const values = props.days.map((d) => d.requests);
  const max = Math.max(...values, 1);
  const w = 280;
  const h = 72;
  const pad = 4;
  if (values.length < 2) return '';
  return values
    .map((value, index) => {
      const x = pad + (index * (w - pad * 2)) / (values.length - 1);
      const y = h - pad - (value / max) * (h - pad * 2);
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
});

const area = computed(() => {
  if (!path.value) return '';
  const w = 280;
  const h = 72;
  const pad = 4;
  return `${path.value} L${w - pad} ${h - pad} L${pad} ${h - pad} Z`;
});
</script>

<template>
  <svg
    class="usage-sparkline"
    viewBox="0 0 280 72"
    role="img"
    :aria-label="days.map((d) => `${d.day}: ${d.requests}`).join(', ')"
  >
    <path v-if="area" class="usage-sparkline__area" :d="area" />
    <path v-if="path" class="usage-sparkline__line" :d="path" fill="none" />
  </svg>
</template>
