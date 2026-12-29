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
  min-width: 0;
  text-align: left;
  border: 1px solid var(--portal-row-border);
  border-radius: 14px;
  background: var(--portal-row-bg);
  color: var(--auriga-text);
}
.desktop-download.is-hero {
  --portal-row-border: #ffffff26;
  --portal-row-bg: #0a192bd9;
  --auriga-text: #f2f8ff;
  --auriga-muted: #adc2d9;
  --portal-link: #8ce4e0;
  --auriga-field-hover: #91c4ff16;
  --auriga-field-bg: #040e1d80;
  --auriga-border: #ffffff26;
  --auriga-border-strong: #ffffff40;
  --auriga-focus: #8ce4e0;
}
.platform-download + .platform-download {
  border-top: 1px solid var(--portal-row-border);
}
</style>
