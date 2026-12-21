<script setup lang="ts">
import { BRAND_NAME } from '@auriga/shared';
import DesktopPlatformDownload from './DesktopPlatformDownload.vue';

withDefaults(defineProps<{ variant?: 'hero' | 'compact' }>(), {
  variant: 'hero',
});
</script>

<template>
  <section
    class="desktop-download"
    :class="`is-${variant}`"
    :aria-label="BRAND_NAME"
  >
    <DesktopPlatformDownload platform="win-x64" :variant="variant" />
    <DesktopPlatformDownload platform="linux-x64" :variant="variant" />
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
.desktop-download.is-compact {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: stretch;
  justify-content: stretch;
  gap: 12px;
}
@media (max-width: 760px) {
  .desktop-download.is-compact {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 640px) {
  .desktop-download {
    flex-direction: column;
  }
}
</style>
