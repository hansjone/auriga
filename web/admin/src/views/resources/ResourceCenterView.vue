<script setup lang="ts">
import ResourceCatalogView from './ResourceCatalogView.vue';
import ResourceModuleShell from '../../admin/ui/ResourceModuleShell.vue';

defineProps<{
  kind: 'plugin' | 'skill';
  phase: 'directory' | 'review' | 'published' | 'distribution';
}>();
</script>
<template>
  <ResourceModuleShell>
    <ResourceCatalogView :key="phase + kind" :phase="phase" :kind="kind" />
  </ResourceModuleShell>
</template>
