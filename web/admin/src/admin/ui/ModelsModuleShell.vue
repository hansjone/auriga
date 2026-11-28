<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useAdminI18n } from '../messages';
import AdminPageHeader from './AdminPageHeader.vue';
import { navigation } from '../navigation';
import '../org-module.css';

const route = useRoute();
const { t } = useAdminI18n();
const modelsNav = navigation.find((item) => item.path === '/models/relay');
const tabs = modelsNav?.children ?? [];
const currentPath = computed(() =>
  typeof route?.path === 'string' ? route.path : '',
);

function tabCurrent(path: string) {
  const current = currentPath.value;
  if (path === '/models/manage') {
    return (
      current === path ||
      current.startsWith(path + '/') ||
      current === '/models/providers' ||
      current === '/models/pools' ||
      current.startsWith('/models/pools/')
    );
  }
  return current === path || current.startsWith(path + '/');
}
</script>

<template>
  <section class="org-module models-module">
    <AdminPageHeader
      :title="t('modelsModuleTitle')"
      :subtitle="t('modelsModuleSubtitle')"
    />
    <nav class="org-module__tabs" :aria-label="t('modelsModuleTitle')">
      <RouterLink
        v-for="[path, key] in tabs"
        :key="path"
        :to="path"
        :aria-current="tabCurrent(path) ? 'page' : undefined"
      >
        {{ t(key) }}
      </RouterLink>
    </nav>
    <div class="org-module__body">
      <slot />
    </div>
  </section>
</template>
