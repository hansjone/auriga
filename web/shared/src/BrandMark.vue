<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 28 });
</script>
<template>
  <img
    class="auriga-mark"
    :width="size"
    :height="size"
    alt=""
    src="/brand/favicon.svg"
  />
</template>
