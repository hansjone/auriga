<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import {
  taxonomyApi,
  indexTerms,
  type TaxChange,
  type Taxonomy,
} from '../../admin/resourceTaxonomy';
import ResourceModuleShell from '../../admin/ui/ResourceModuleShell.vue';
import ResourceOrganizer from './ResourceOrganizer.vue';
import TaxonomyTerms from './TaxonomyTerms.vue';

const { t } = useI18n({ useScope: 'local', messages: catalogMessages });
const modes = ['organize', 'categories', 'tagsAdmin'] as const;
const mode = ref<(typeof modes)[number]>('organize');
const snapshot = shallowRef<Taxonomy>();
const index = computed(() => snapshot.value && indexTerms(snapshot.value));
const editable = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const initialCategory = ref('');
const initialTag = ref('');
function switchTab(tab: typeof mode.value, category = '', tag = '') {
  if (busy.value) return;
  mode.value = tab;
  initialCategory.value = category;
  initialTag.value = tag;
  notice.value = '';
}
async function load() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  snapshot.value = undefined;
  initialCategory.value = '';
  initialTag.value = '';
  try {
    const { permissions } = await adminApi.membership();
    editable.value = permissions.includes('resource.versions.publish');
    if (!editable.value && !permissions.includes('resource.versions.review')) {
      error.value = t('forbidden');
      return;
    }
    snapshot.value = await taxonomyApi.read();
  } catch (e) {
    error.value = resourceOperationError(e, t);
  } finally {
    busy.value = false;
  }
}
async function save(change: TaxChange) {
  if (!editable.value || busy.value || !snapshot.value) return false;
  busy.value = true;
  notice.value = '';
  try {
    snapshot.value = await taxonomyApi.change(change, snapshot.value.revision);
    notice.value = t('termSaved');
    return true;
  } catch (e) {
    if (isApiError(e) && [409, 412].includes(e.status)) {
      error.value = resourceOperationError(e, t);
      snapshot.value = undefined;
      return false;
    }
    throw e;
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>
<template>
  <ResourceModuleShell>
    <div class="resource-phase-toolbar">
      <div class="org-segmented">
        <button
          v-for="tab in modes"
          :key="tab"
          class="org-segmented__link"
          :disabled="busy"
          :aria-current="mode === tab ? 'page' : undefined"
          :data-testid="tab"
          @click="switchTab(tab)"
        >
          {{ t(tab) }}
        </button>
      </div>
      <ElButton :loading="busy" @click="load">{{ t('refreshTax') }}</ElButton>
    </div>
    <p v-if="error" class="org-error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <template v-if="snapshot && index">
      <p v-if="!editable" class="resource-attr">{{ t('readonlyTax') }}</p>
      <ResourceOrganizer
        v-if="mode === 'organize'"
        :snapshot="snapshot"
        :index="index"
        :editable="editable"
        :busy="busy"
        :save="save"
        :initial-category="initialCategory"
        :initial-tag="initialTag"
        @add-category="switchTab('categories')"
      />
      <TaxonomyTerms
        v-else
        :key="mode"
        :snapshot="snapshot"
        :index="index"
        :tags="mode === 'tagsAdmin'"
        :editable="editable"
        :busy="busy"
        :save="save"
        @view="(category, tag) => switchTab('organize', category, tag)"
      />
    </template>
    <p v-else-if="busy" role="status">{{ t('loading') }}</p>
  </ResourceModuleShell>
</template>
<style>
.tax-controls,
.tax-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.tax-controls {
  margin: 12px 0;
}
.tax-controls input[type='search'] {
  min-width: 190px;
  flex: 1;
  max-width: 380px;
}
.tax-grid {
  overflow: auto;
  border: 1px solid var(--auriga-border);
  border-radius: 10px;
  background: var(--auriga-surface);
}
.tax-grid table {
  border-collapse: collapse;
  width: 100%;
  font-size: 13px;
  text-align: left;
}
.tax-grid th,
.tax-grid td {
  padding: 12px;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--auriga-border);
}
.tax-grid th {
  background: var(--admin-soft);
  color: var(--auriga-muted);
  font-weight: 500;
  white-space: nowrap;
}
.tax-grid td:last-child {
  white-space: nowrap;
}
.tax-grid tbody tr:hover,
.tax-grid tr.selected {
  background: var(--admin-soft);
}
.tax-grid .tax-name {
  min-width: 160px;
}
.tax-grid .tax-alias {
  min-width: 160px;
}
.tax-controls select,
.tax-controls input,
.tax-form input:not([type='checkbox']),
.tax-form textarea,
.tax-form select {
  min-width: 0;
  max-width: 100%;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  padding: 7px 9px;
  color: var(--auriga-text);
  background: var(--auriga-surface);
  font: inherit;
}
.tax-form,
.tax-form label {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.tax-form {
  gap: 16px;
}
.tax-form p {
  margin: 0;
}
.tax-form .tax-row {
  justify-content: flex-end;
}
.tax-chip {
  display: inline-block;
  padding: 3px 7px;
  margin: 2px;
  border-radius: 5px;
  background: var(--admin-soft);
  color: var(--auriga-text);
}
.tax-hint {
  color: var(--auriga-muted);
  font-size: 12px;
  line-height: 1.6;
}
.tax-grid .el-button + .el-button,
.tax-row .el-button + .el-button,
.tax-controls .el-button + .el-button {
  margin-left: 0;
}
</style>
