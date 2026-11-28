<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  value?: string | null;
  locale?: string;
  empty?: string;
}>();

const display = computed(() => {
  if (!props.value) return props.empty || '—';
  const time = Date.parse(props.value);
  if (!Number.isFinite(time)) return props.value;
  return new Date(time).toLocaleString(props.locale || undefined);
});
</script>

<template>
  <time
    class="admin-datetime"
    :datetime="value || undefined"
    :title="value || undefined"
    >{{ display }}</time
  >
</template>
