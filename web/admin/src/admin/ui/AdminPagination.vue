<script setup lang="ts">
import AdminPageSummary from './AdminPageSummary.vue';
import { computed } from 'vue';
import { ElSelect, ElOption } from 'element-plus';

const props = withDefaults(
  defineProps<{
    loading?: boolean;
    canPrevious?: boolean;
    canNext?: boolean;
    /** Current page item count (this page only — never treated as a total). */
    itemCount?: number;
    total?: number;
    /** 1-based page index when known from cursor history / local page. */
    page?: number;
    pageSize?: number;
    pageSizeOptions?: number[];
    /** Hard server max (OpenAPI Limit maximum is 200). */
    maxLimit?: number;
    showPageSize?: boolean;
    /** Hide the whole bar when a single short page has no navigation. */
    hideWhenIdle?: boolean;
    summary?: string;
    pageSizeLabel?: string;
    pageLabel?: string;
    previousLabel: string;
    nextLabel: string;
  }>(),
  {
    loading: false,
    canPrevious: false,
    canNext: false,
    itemCount: 0,
    total: undefined,
    page: 1,
    pageSize: 20,
    pageSizeOptions: () => [10, 20, 50, 100],
    maxLimit: 200,
    showPageSize: true,
    hideWhenIdle: false,
    summary: '',
    pageSizeLabel: '',
    pageLabel: '',
  },
);

const emit = defineEmits<{
  previous: [];
  next: [];
  'update:pageSize': [size: number];
}>();

const sizes = computed(() =>
  [...new Set(props.pageSizeOptions)]
    .filter((size) => size >= 1 && size <= props.maxLimit)
    .sort((a, b) => a - b),
);

// A cursor can still lead back from an emptied page. Keep that route usable.
const showNavigation = computed(
  () =>
    props.canPrevious ||
    props.canNext ||
    props.total === undefined ||
    props.total > props.pageSize,
);

const visible = computed(() => {
  if (props.total !== undefined || !props.hideWhenIdle) return true;
  // Keep the bar when navigation exists; otherwise hide idle single pages.
  return (
    props.canPrevious ||
    props.canNext ||
    (props.showPageSize && sizes.value.length > 1 && props.itemCount > 0)
  );
});

function onPageSize(value: number | string) {
  const size = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(size) || size === props.pageSize) return;
  emit('update:pageSize', size);
}
</script>

<template>
  <div v-if="visible" class="admin-pagination">
    <AdminPageSummary :total="total" :page-size="pageSize">{{
      summary
    }}</AdminPageSummary>
    <div class="admin-pagination__controls">
      <label v-if="showPageSize && sizes.length" class="admin-pagination__size">
        <span v-if="pageSizeLabel">{{ pageSizeLabel }}</span>
        <ElSelect
          :model-value="pageSize"
          :disabled="loading"
          size="small"
          :aria-label="pageSizeLabel || previousLabel"
          @update:model-value="onPageSize"
        >
          <ElOption
            v-for="size in sizes"
            :key="size"
            :value="size"
            :label="String(size)"
          />
        </ElSelect>
      </label>
      <template v-if="showNavigation">
        <button
          type="button"
          class="admin-pagination__btn"
          :disabled="loading || !canPrevious"
          :aria-label="previousLabel"
          :title="previousLabel"
          @click="emit('previous')"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none">
            <path
              d="M10 3.5 5.5 8 10 12.5"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <span v-if="pageLabel || page" class="admin-pagination__page">
          {{ pageLabel || page }}
        </span>
        <button
          type="button"
          class="admin-pagination__btn"
          :disabled="loading || !canNext"
          :aria-label="nextLabel"
          :title="nextLabel"
          @click="emit('next')"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none">
            <path
              d="M6 3.5 10.5 8 6 12.5"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </template>
    </div>
  </div>
</template>
