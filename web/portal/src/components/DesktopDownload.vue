<script setup lang="ts">
import { ref } from 'vue';
import { BRAND_NAME } from '@auriga/shared';
import DesktopPlatformDownload from './DesktopPlatformDownload.vue';

withDefaults(defineProps<{ variant?: 'hero' | 'compact' }>(), {
  variant: 'hero',
});
const platforms = ref<Array<{ id: 'win-x64' | 'linux-x64'; visible: boolean }>>(
  [
    { id: 'win-x64', visible: false },
    { id: 'linux-x64', visible: false },
  ],
);
</script>

<template>
  <section
    v-if="platforms.length"
    v-show="platforms.some((item) => item.visible)"
    class="desktop-download"
    :class="`is-${variant}`"
    :aria-label="BRAND_NAME"
  >
    <slot />
    <div class="platforms">
      <DesktopPlatformDownload
        v-for="platform in platforms"
        :key="platform.id"
        :platform="platform.id"
        @visible="platform.visible = true"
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
  --download-bg: #0b243dd9;
  --auriga-text: #f2f8ff;
  --auriga-muted: #c9dff2;
  --portal-link: #91efe3;
  --auriga-border-strong: #c4e7ff45;
  --auriga-focus: #9af8ea;
}
</style>
