<script setup lang="ts">
withDefaults(
  defineProps<{
    label: string;
    tone?: 'ok' | 'warn' | 'bad' | 'neutral';
  }>(),
  { tone: 'neutral' },
);
</script>

<template>
  <span class="admin-status" :data-tone="tone" :title="label">
    <span class="admin-status__dot" aria-hidden="true" />
    <span class="admin-status__label">{{ label }}</span>
  </span>
</template>
