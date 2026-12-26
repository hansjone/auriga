<script setup lang="ts">
import { computed } from 'vue';
import { useEntry } from '../adminEntry';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import AdminPageHeader from './AdminPageHeader.vue';
import { catalogMessages } from '../resourceCatalogMessages';
import '../org-module.css';
import '../resource-module.css';

const route = useRoute();
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });

const entry = useEntry();
const kindTabs = computed(() =>
  [
    { path: '/resources/plugins', key: 'plugin' as const },
    { path: '/resources/skills', key: 'skill' as const },
    { path: '/resources/taxonomy', key: 'taxonomy' as const },
    { path: '/resources/install-requests', key: 'installRequests' as const },
  ].filter((tab) => entry.value(tab.path)),
);

function kindCurrent(path: string) {
  const current = typeof route?.path === 'string' ? route.path : '';
  return current === path || current.startsWith(path + '/');
}
</script>

<template>
  <section class="org-module resource-module">
    <AdminPageHeader
      :title="t('resourceModuleTitle')"
      :subtitle="t('resourceModuleSubtitle')"
    />
    <p
      v-if="route?.redirectedFrom?.path === '/resources/tools'"
      role="status"
      class="resource-notice"
    >
      {{ t('toolsRedirect') }}
    </p>
    <nav class="org-module__tabs" :aria-label="t('resourceModuleTitle')">
      <RouterLink
        v-for="tab in kindTabs"
        :key="tab.path"
        :to="entry(tab.path)!"
        :aria-current="kindCurrent(tab.path) ? 'page' : undefined"
      >
        {{ t(tab.key) }}
      </RouterLink>
    </nav>
    <div class="org-module__body">
      <slot />
    </div>
  </section>
</template>
