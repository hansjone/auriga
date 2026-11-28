<script setup lang="ts">
defineProps<{
  message: string;
}>();
</script>

<template>
  <p class="admin-empty-state" role="status">{{ message }}</p>
</template>
