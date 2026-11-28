<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { catalogMessages } from '../resourceCatalogMessages';

export type ResourcePermissions = {
  tools: string[];
  outboundHosts: string[];
  dataAccess: string[];
};

const props = defineProps<{
  permissions?: ResourcePermissions | null;
}>();

const { t } = useI18n({ useScope: 'local', messages: catalogMessages });

const safe = computed<ResourcePermissions>(() => ({
  tools: props.permissions?.tools ?? [],
  outboundHosts: props.permissions?.outboundHosts ?? [],
  dataAccess: props.permissions?.dataAccess ?? [],
}));

const empty = computed(
  () =>
    !safe.value.tools.length &&
    !safe.value.outboundHosts.length &&
    !safe.value.dataAccess.length,
);

const workspace = computed(() => safe.value.dataAccess.map((item) => t(item)));
</script>

<template>
  <section class="resource-permission-view" data-testid="catalog-permissions">
    <p v-if="empty" class="resource-permission-view__empty">
      {{ t('noExtraPermissions') }}
    </p>
    <div v-else class="resource-permission-view__groups">
      <div class="resource-permission-view__group">
        <h4>{{ t('permissionTools') }}</h4>
        <ul v-if="safe.tools.length">
          <li v-for="tool in safe.tools" :key="tool">
            <code>{{ tool }}</code>
          </li>
        </ul>
        <p v-else class="resource-permission-view__none">{{ t('none') }}</p>
      </div>
      <div class="resource-permission-view__group">
        <h4>{{ t('permissionHosts') }}</h4>
        <ul v-if="safe.outboundHosts.length">
          <li v-for="host in safe.outboundHosts" :key="host">
            <code>{{ host }}</code>
          </li>
        </ul>
        <p v-else class="resource-permission-view__none">{{ t('none') }}</p>
      </div>
      <div class="resource-permission-view__group">
        <h4>{{ t('workspaceAccess') }}</h4>
        <ul v-if="workspace.length">
          <li v-for="item in workspace" :key="item">{{ item }}</li>
        </ul>
        <p v-else class="resource-permission-view__none">{{ t('none') }}</p>
      </div>
    </div>
    <p class="resource-permission-view__note">
      {{ t('permissionDeclaredNote') }}
    </p>
  </section>
</template>

<style scoped>
.resource-permission-view__groups {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
}
.resource-permission-view__group {
  border: 1px solid var(--auriga-border);
  border-radius: var(--admin-radius);
  padding: 10px 12px;
  background: var(--auriga-surface);
}
.resource-permission-view__group h4 {
  margin: 0 0 8px;
  font-size: var(--admin-font-sm);
  font-weight: 600;
}
.resource-permission-view__group ul {
  margin: 0;
  padding-left: 18px;
  font-size: var(--admin-font-sm);
}
.resource-permission-view__group code {
  font-size: 12px;
}
.resource-permission-view__none,
.resource-permission-view__empty {
  margin: 0;
  color: var(--auriga-muted);
  font-size: var(--admin-font-sm);
}
.resource-permission-view__note {
  margin: 12px 0 0;
  color: var(--auriga-muted);
  font-size: var(--admin-font-xs);
}
</style>
