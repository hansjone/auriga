<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAdminI18n } from '../admin/messages';
import RuntimeModuleShell from '../admin/ui/RuntimeModuleShell.vue';
import PlacementAdministration from './placements/PlacementAdministration.vue';
import '../admin/org-module.css';
import '../admin/resource-module.css';

const { t } = useAdminI18n();
const route = useRoute();
const router = useRouter();

const panels = [
  { key: 'capacity' as const, label: 'maintenanceCapacity' },
  { key: 'rebuild' as const, label: 'maintenanceRebuild' },
  { key: 'migration' as const, label: 'maintenanceMigration' },
];

const panel = computed(() => {
  const value = route.query.panel;
  if (value === 'rebuild' || value === 'migration' || value === 'capacity')
    return value;
  return 'capacity';
});

const wizard = computed(
  () =>
    panel.value === 'migration' &&
    (route.query.wizard === '1' || typeof route.query.planId === 'string'),
);

function setPanel(next: (typeof panels)[number]['key']) {
  if (next === panel.value && !wizard.value) return;
  void router.replace({
    path: '/runtime/maintenance',
    query: { panel: next },
  });
}

watch(
  () => route.query.panel,
  (value) => {
    if (value === 'rebuild' || value === 'migration' || value === 'capacity')
      return;
    void router.replace({
      path: '/runtime/maintenance',
      query: { panel: 'capacity' },
    });
  },
  { immediate: true },
);
</script>

<template>
  <RuntimeModuleShell>
    <div
      class="org-segmented resource-phase-toolbar"
      role="tablist"
      :aria-label="t('navMaintenance')"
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
    <PlacementAdministration :key="panel" :panel="panel" :wizard="wizard" />
  </RuntimeModuleShell>
</template>

<style scoped>
.resource-phase-toolbar {
  margin-bottom: 16px;
  justify-self: start;
  width: fit-content;
}
</style>
