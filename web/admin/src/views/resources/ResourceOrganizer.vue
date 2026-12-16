<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import {
  termLabel,
  tagKey,
  type TaxChange,
  type Taxonomy,
  type TaxPackage,
  type indexTerms,
} from '../../admin/resourceTaxonomy';
import AdminDialog from '../../admin/AdminDialog.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import CategorySelector from './CategorySelector.vue';

const props = defineProps<{
  snapshot: Taxonomy;
  index: ReturnType<typeof indexTerms>;
  editable: boolean;
  busy: boolean;
  initialCategory: string;
  initialTag: string;
  save: (change: TaxChange) => Promise<boolean>;
}>();
defineEmits<{ addCategory: [] }>();
const { t, locale } = useI18n({ useScope: 'local', messages: catalogMessages });
const category = ref(props.initialCategory);
const kind = ref('');
const query = ref('');
const tag = ref(props.initialTag);
const page = ref(1);
const pageSize = ref(20);
const selected = ref<string[]>([]);
const assigning = ref<TaxPackage[]>([]);
const categoryIds = ref<string[]>([]);
const error = ref('');
const categoryById = computed(
  () => new Map(props.snapshot.categories.map((c) => [c.id, c])),
);
function categoryLabel(id: string) {
  const c = categoryById.value.get(id);
  return c ? termLabel(c, locale.value) : id;
}
const unassigned = computed(
  () => props.index.entries.filter(({ pkg }) => !pkg.categoryIds.length).length,
);
const matches = computed(() => {
  const term = tagKey(query.value);
  return props.index.entries.filter(
    ({ pkg, terms, unmapped, search }) =>
      (!kind.value || pkg.kind === kind.value) &&
      (!category.value ||
        (category.value === ':none'
          ? !pkg.categoryIds.length
          : pkg.categoryIds.includes(category.value))) &&
      (!tag.value ||
        (tag.value === ':unknown'
          ? unmapped.length
          : terms.some((item) => item.id === tag.value))) &&
      (!term || search.includes(term)),
  );
});
const visible = computed(() =>
  matches.value.slice(
    (page.value - 1) * pageSize.value,
    page.value * pageSize.value,
  ),
);
watch([category, kind, tag, query], () => {
  page.value = 1;
  selected.value = [];
});
watch(pageSize, () => {
  page.value = 1;
});
const selectedPage = computed({
  get: () =>
    visible.value.length > 0 &&
    visible.value.every(({ pkg }) => selected.value.includes(pkg.id)),
  set: (on: boolean) => {
    const next = new Set(selected.value);
    for (const { pkg } of visible.value)
      if (on) next.add(pkg.id);
      else next.delete(pkg.id);
    selected.value = Array.from(next);
  },
});
function open(items: TaxPackage[]) {
  if (!items.length || items.length > 500 || !props.editable) return;
  const current = items[0].categoryIds;
  categoryIds.value = items.every(
    (p) => p.categoryIds.join() === current.join(),
  )
    ? [...current]
    : [];
  assigning.value = items;
  error.value = '';
}
function openSelection() {
  const ids = new Set(selected.value);
  open(
    matches.value.filter(({ pkg }) => ids.has(pkg.id)).map(({ pkg }) => pkg),
  );
}
async function assign() {
  if (!categoryIds.value[0] || props.busy || !assigning.value.length) return;
  error.value = '';
  try {
    if (
      await props.save({
        action: 'assign',
        packageIds: assigning.value.map((p) => p.id),
        categoryIds: [...categoryIds.value],
      })
    ) {
      assigning.value = [];
      selected.value = [];
      page.value = Math.min(
        page.value,
        Math.max(1, Math.ceil(matches.value.length / pageSize.value)),
      );
    }
  } catch (e) {
    error.value = resourceOperationError(e, t);
  }
}
</script>
<template>
  <div class="tax-controls">
    <input
      v-model="query"
      type="search"
      :placeholder="t('taxSearch')"
      :aria-label="t('taxSearch')"
    />
    <select v-model="kind" :aria-label="t('typeColumn')">
      <option value="">{{ t('allKinds') }}</option>
      <option value="plugin">{{ t('plugin') }}</option>
      <option value="skill">{{ t('skill') }}</option>
    </select>
    <select
      v-model="category"
      :aria-label="t('allCategories')"
      data-testid="tax-category"
    >
      <option value="">{{ t('allCategories') }}</option>
      <option value=":none">{{ t('unassigned') }} ({{ unassigned }})</option>
      <option v-for="c in snapshot.categories" :key="c.id" :value="c.id">
        {{ termLabel(c, locale) }}
      </option>
    </select>
    <select v-model="tag" :aria-label="t('allTags')">
      <option value="">{{ t('allTags') }}</option>
      <option value=":unknown">{{ t('unknown') }}</option>
      <option v-for="item in snapshot.tags" :key="item.id" :value="item.id">
        {{ termLabel(item, locale) }}
      </option>
    </select>
    <ElButton v-if="editable" @click="$emit('addCategory')">{{
      t('openTax')
    }}</ElButton>
  </div>
  <div v-if="editable" class="tax-controls">
    <ElButton
      type="primary"
      data-testid="tax-batch"
      :disabled="!selected.length || selected.length > 500"
      @click="openSelection"
      >{{ t('assignCategories') }}</ElButton
    >
    <span>{{ t('selectedPackages', { count: selected.length }) }}</span>
    <ElButton
      link
      type="primary"
      :disabled="!matches.length || matches.length > 500"
      @click="selected = matches.map(({ pkg }) => pkg.id)"
      >{{ t('allMatches') }}</ElButton
    >
    <ElButton v-if="selected.length" link @click="selected = []">{{
      t('clearSelection')
    }}</ElButton>
    <small v-if="matches.length > 500" class="tax-hint">{{
      t('batchLimit')
    }}</small>
  </div>
  <div class="tax-grid">
    <table>
      <thead>
        <tr>
          <th v-if="editable">
            <input
              v-model="selectedPage"
              type="checkbox"
              :aria-label="t('pageSelect')"
              :disabled="!visible.length"
            />
          </th>
          <th>{{ t('resourceName') }}</th>
          <th>{{ t('typeColumn') }}</th>
          <th>{{ t('primary') }}</th>
          <th>{{ t('secondary') }}</th>
          <th>{{ t('taxLabels') }}</th>
          <th v-if="editable">{{ t('actionsTax') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="{ pkg, terms, unmapped } in visible"
          :key="pkg.id"
          :class="{ selected: selected.includes(pkg.id) }"
        >
          <td v-if="editable">
            <input
              v-model="selected"
              :value="pkg.id"
              type="checkbox"
              :aria-label="t('choosePage', { name: pkg.name })"
            />
          </td>
          <td class="tax-name">
            <strong>{{ pkg.name }}</strong>
          </td>
          <td>{{ t(pkg.kind) }}</td>
          <td>
            {{
              pkg.categoryIds.length
                ? categoryLabel(pkg.categoryIds[0])
                : t('unassigned')
            }}
          </td>
          <td>
            {{ pkg.categoryIds[1] ? categoryLabel(pkg.categoryIds[1]) : '—' }}
          </td>
          <td class="tax-alias">
            <span v-for="item in terms" :key="item.id" class="tax-chip">{{
              termLabel(item, locale)
            }}</span
            ><span
              v-for="name in unmapped"
              :key="'u:' + name"
              class="tax-chip unmapped"
              :title="t('unknown')"
              >{{ name }}</span
            >
          </td>
          <td v-if="editable">
            <ElButton link type="primary" @click="open([pkg])">{{
              t('assignCategories')
            }}</ElButton>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="!visible.length" class="empty">{{ t('noneFound') }}</p>
    <AdminPagination
      v-model:page-size="pageSize"
      :total="matches.length"
      :page="page"
      :page-size-label="t('pageSize')"
      :previous-label="t('previous')"
      :next-label="t('next')"
      :summary="t('totalPackages', { count: matches.length })"
      :can-previous="page > 1"
      :can-next="page * pageSize < matches.length"
      @previous="page--"
      @next="page++"
    />
  </div>
  <AdminDialog
    :open="!!assigning.length"
    :title="t('assignCategories')"
    width="min(520px,94vw)"
    :locked="busy"
    @close="assigning = []"
  >
    <form class="tax-form" @submit.prevent="assign">
      <p>{{ t('batchHint', { count: assigning.length }) }}</p>
      <div class="batch-list">
        <span v-for="p in assigning" :key="p.id" class="tax-chip"
          >{{ p.name }} · {{ t(p.kind) }}</span
        >
      </div>
      <CategorySelector
        v-model="categoryIds"
        :categories="snapshot.categories"
      />
      <p v-if="error" class="org-error" role="alert">{{ error }}</p>
      <div class="tax-row">
        <ElButton :disabled="busy" @click="assigning = []">{{
          t('cancel')
        }}</ElButton
        ><ElButton
          type="primary"
          native-type="submit"
          :loading="busy"
          :disabled="!categoryIds.length"
          >{{ t('confirm') }}</ElButton
        >
      </div>
    </form>
  </AdminDialog>
</template>
<style scoped>
.unmapped {
  border: 1px dashed var(--auriga-muted);
  background: transparent;
}
.batch-list {
  max-height: 8rem;
  overflow: auto;
  overflow-wrap: anywhere;
}
.empty {
  text-align: center;
}
</style>
