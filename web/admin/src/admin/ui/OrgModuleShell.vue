<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useAdminI18n } from '../messages';
import AdminPageHeader from './AdminPageHeader.vue';
import { useModuleTabs } from '../adminEntry';
import '../org-module.css';

const route = useRoute();
const { t } = useAdminI18n();
const tabs = useModuleTabs('navMembers');
const currentPath = computed(() =>
  typeof route?.path === 'string' ? route.path : '',
);
</script>

<template>
  <section class="org-module">
    <AdminPageHeader
      :title="t('orgModuleTitle')"
      :subtitle="t('orgModuleSubtitle')"
    />
    <nav class="org-module__tabs" :aria-label="t('orgModuleTitle')">
      <RouterLink
        v-for="[path, key] in tabs"
        :key="path"
        :to="path"
        :aria-current="
          currentPath === path || currentPath.startsWith(path + '/')
            ? 'page'
            : undefined
        "
      >
        {{ t(key) }}
      </RouterLink>
    </nav>
    <div class="org-module__body">
      <slot />
    </div>
  </section>
</template>
