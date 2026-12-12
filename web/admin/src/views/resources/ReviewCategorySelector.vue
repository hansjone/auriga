<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { taxonomyApi, type Category } from '../../admin/resourceTaxonomy';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import CategorySelector from './CategorySelector.vue';

const props = defineProps<{ packageId: string; inherited?: string[] }>();
const ids = defineModel<string[]>({ required: true });
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });
const categories = shallowRef<Category[]>();
const error = ref('');
let alive = true;
onBeforeUnmount(() => {
  alive = false;
});
async function load() {
  error.value = '';
  try {
    const snapshot = await taxonomyApi.read();
    if (!alive) return;
    // A pending approval can contain a newer proposal than the published package.
    const existing =
      props.inherited ??
      snapshot.packages.find((pkg) => pkg.id === props.packageId)
        ?.categoryIds ??
      [];
    categories.value = snapshot.categories;
    ids.value = existing.every((id) =>
      snapshot.categories.some((c) => c.enabled && c.id === id),
    )
      ? [...existing]
      : [];
  } catch (e) {
    error.value = resourceOperationError(e, t);
  }
}
onMounted(load);
</script>
<template>
  <CategorySelector v-if="categories" v-model="ids" :categories="categories" />
  <p v-else-if="error" role="alert">
    {{ error }} <ElButton @click="load">{{ t('retryAction') }}</ElButton>
  </p>
  <p v-else role="status">{{ t('loading') }}</p>
</template>
