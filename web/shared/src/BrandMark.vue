<script setup lang="ts">
// Served by the portal and admin hosts, outside the shared library bundle.
const brandIcon = '/brand/favicon.svg';
withDefaults(defineProps<{ size?: number }>(), { size: 28 });
</script>
<template>
  <img
    class="auriga-mark"
    :width="size"
    :height="size"
    alt=""
    :src="brandIcon"
  />
</template>
