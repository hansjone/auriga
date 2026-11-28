<script setup lang="ts">
defineProps<{
  steps: string[];
  current: number;
}>();
</script>

<template>
  <ol class="admin-stepper" aria-label="steps">
    <li
      v-for="(label, index) in steps"
      :key="label"
      class="admin-stepper__item"
      :aria-current="current === index + 1 ? 'step' : undefined"
      :data-done="index + 1 < current ? '' : undefined"
    >
      <span class="admin-stepper__index" aria-hidden="true">{{
        index + 1
      }}</span>
      <span class="admin-stepper__label">{{ label }}</span>
    </li>
  </ol>
</template>
