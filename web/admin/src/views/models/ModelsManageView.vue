<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAdminI18n } from '../../admin/messages';
import ModelsModuleShell from '../../admin/ui/ModelsModuleShell.vue';
import ProvidersView from './ProvidersView.vue';
import '../../admin/org-module.css';
import '../../admin/resource-module.css';

const { t } = useAdminI18n();
const route = useRoute();
const router = useRouter();

const panels = [
  { key: 'pools' as const, label: 'navRelayPools' },
  { key: 'providers' as const, label: 'navRelayProviders' },
];

const panel = computed(() => {
  const value = route.query.panel;
  if (value === 'providers' || value === 'pools') return value;
  return 'pools';
});

function setPanel(next: (typeof panels)[number]['key']) {
  if (next === panel.value) return;
  void router.replace({
    path: '/models/manage',
    query: { panel: next },
  });
}

watch(
  () => route.query.panel,
  (value) => {
    if (value === 'providers' || value === 'pools') return;
    void router.replace({
      path: '/models/manage',
      query: { panel: 'pools' },
    });
  },
  { immediate: true },
);
</script>

<template>
  <ModelsModuleShell>
    <div
      class="org-segmented resource-phase-toolbar"
      role="tablist"
      :aria-label="t('navRelayManage')"
    >
      <button
        v-for="item in panels"
        :key="item.key"
        type="button"
        class="org-segmented__link"
        role="tab"
        :aria-selected="panel === item.key"
        @click="setPanel(item.key)"
      >
        {{ t(item.label) }}
      </button>
    </div>
    <ProvidersView :panel="panel" />
  </ModelsModuleShell>
</template>

<style scoped>
.resource-phase-toolbar {
  margin-bottom: 16px;
  justify-self: start;
  width: fit-content;
}
</style>
