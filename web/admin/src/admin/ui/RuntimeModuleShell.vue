<script setup lang="ts">
import { computed, inject } from 'vue';
import { useRoute } from 'vue-router';
import { useAdminI18n } from '../messages';
import AdminPageHeader from './AdminPageHeader.vue';
import { agentAccessKey, navigation } from '../navigation';
import '../org-module.css';

const route = useRoute();
const { t } = useAdminI18n();
const agentAccess = inject(agentAccessKey, undefined);
const runtimeNav = navigation.find((item) => item.key === 'navRuntime');
const tabs = computed(() =>
  (runtimeNav?.children ?? []).filter(
    ([path]) => path !== '/runtime/agents' || agentAccess?.value,
  ),
);
const currentPath = computed(() =>
  typeof route?.path === 'string' ? route.path : '',
);

function tabCurrent(path: string) {
  const current = currentPath.value;
  return current === path || current.startsWith(path + '/');
}
</script>

<template>
  <section class="org-module runtime-module">
    <AdminPageHeader :title="t('runtimeModuleTitle')" />
    <nav class="org-module__tabs" :aria-label="t('runtimeModuleTitle')">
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
