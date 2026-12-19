<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { navigation } from '../admin/navigation';
import { useAdminI18n } from '../admin/messages';
import { catalogMessages } from '../admin/resourceCatalogMessages';
import ResourceModuleShell from '../admin/ui/ResourceModuleShell.vue';
import '../admin/org-module.css';

const { t, mergeLocaleMessage } = useAdminI18n();
for (const locale of ['zh-CN', 'en'] as const) {
  const { toolIntro, workflowIntro } = catalogMessages[locale];
  mergeLocaleMessage(locale, { toolIntro, workflowIntro });
}
const route = useRoute();
const title = computed(
  () =>
    navigation
      .flatMap((item) => [[item.path, item.key], ...item.children])
      .find(([path]) => path === route.path)?.[1] ?? 'navNotOpen',
);
const explanation = computed(() =>
  route.path.startsWith('/models')
    ? 'navModelsDetail'
    : route.path === '/overview'
      ? 'navOverviewDetail'
      : 'navNotOpenDetail',
);
const toolsReserved = computed(() => route.path === '/resources/tools');
</script>
<template>
  <section v-if="route.meta.missing" class="resource-page">
    <header class="resource-head">
      <h1>{{ t('navMissing') }}</h1>
    </header>
    <RouterLink to="/overview">{{ t('navOverview') }}</RouterLink>
  </section>
  <ResourceModuleShell v-else-if="toolsReserved">
    <p class="resource-notice">{{ t('toolIntro') }}</p>
    <p>{{ t('workflowIntro') }}</p>
  </ResourceModuleShell>
  <section v-else class="resource-page">
    <header class="resource-head">
      <h1>{{ t(title) }}</h1>
    </header>
    <p class="resource-notice">{{ t('navNotOpen') }}</p>
    <p>{{ t(explanation) }}</p>
    <p v-if="$route.path.startsWith('/resources')">
      {{ t('resourceBoundary') }}
    </p>
    <RouterLink v-if="$route.path.startsWith('/resources')" to="/resources"
      >{{ t('resourceCatalog') }} →</RouterLink
    >
  </section>
</template>
