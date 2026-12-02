<script setup lang="ts">
import { BRAND_NAME } from '@auriga/shared';
import DesktopPlatformDownload from './DesktopPlatformDownload.vue';
</script>

<template>
  <section class="desktop-download" :aria-label="BRAND_NAME">
    <DesktopPlatformDownload platform="win-x64" />
    <DesktopPlatformDownload platform="linux-x64" />
  </section>
</template>

<style scoped>
.desktop-download {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
@media (max-width: 640px) {
  .desktop-download {
    flex-direction: column;
  }
}
</style>
