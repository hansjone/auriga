<script setup lang="ts">
import { ref } from 'vue';
import { BRAND_NAME } from '@auriga/shared';
import DesktopPlatformDownload from './DesktopPlatformDownload.vue';

withDefaults(defineProps<{ variant?: 'hero' | 'compact' }>(), {
  variant: 'hero',
});
const platforms = ref<Array<'win-x64' | 'linux-x64'>>(['win-x64', 'linux-x64']);
const hasResult = ref(false);
</script>

<template>
  <section
    v-if="platforms.length"
    v-show="hasResult"
    class="desktop-download"
    :class="`is-${variant}`"
    :aria-label="BRAND_NAME"
  >
    <slot />
    <div class="platforms">
      <DesktopPlatformDownload
        v-for="platform in platforms"
        :key="platform"
        :platform="platform"
        @visible="hasResult = true"
        @empty="platforms = platforms.filter((item) => item !== platform)"
      />
    </div>
  </section>
</template>

<style scoped>
.desktop-download {
  --download-bg: var(--auriga-field-bg);
  min-width: 0;
}
.platforms {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  align-items: center;
  gap: 12px;
}
.is-hero {
  --download-bg: #122d48d9;
  --auriga-text: #f2f8ff;
  --auriga-muted: #adc2d9;
  --portal-link: #9acafb;
  --auriga-border-strong: #ffffff40;
  --auriga-focus: #8ce4e0;
}
.is-compact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 24px;
  padding-top: 20px;
  border-top: 1px solid var(--portal-row-border);
}
</style>
