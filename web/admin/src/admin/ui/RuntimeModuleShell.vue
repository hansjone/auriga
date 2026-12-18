<script setup lang="ts">
import { computed, inject } from 'vue';
import { hasCloudAgents } from '@auriga/shared';
import { useRoute } from 'vue-router';
import { useAdminI18n } from '../messages';
import AdminPageHeader from './AdminPageHeader.vue';
import {
  agentAccessKey,
  headquartersAccessKey,
  navigation,
} from '../navigation';
import '../org-module.css';

const route = useRoute();
const { t } = useAdminI18n();
const cloud = hasCloudAgents();
const agentAccess = inject(agentAccessKey, undefined);
const runtimeNav = navigation.find((item) => item.path === '/instances');
const headquartersAccess = inject(headquartersAccessKey, undefined);
const tabs = computed(() =>
  (runtimeNav?.children ?? []).filter(([path]) =>
    cloud
      ? path === '/runtime/devices' ||
        (path === '/runtime/agents' && agentAccess?.value)
      : path !== '/runtime/agents' &&
        (path !== '/runtime/headquarters' || headquartersAccess?.value),
  ),
);
const currentPath = computed(() =>
  typeof route?.path === 'string' ? route.path : '',
);

function tabCurrent(path: string) {
  const current = currentPath.value;
  if (path === '/runtime/maintenance') {
    return (
      current === path ||
      current.startsWith(path + '/') ||
      current === '/instances/migration'
    );
  }
  return current === path || current.startsWith(path + '/');
}
</script>

<template>
  <section class="org-module runtime-module">
    <AdminPageHeader
      :title="t('runtimeModuleTitle')"
      :subtitle="cloud ? undefined : t('runtimeModuleSubtitle')"
    />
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
