<script setup lang="ts">
import { computed } from 'vue';
import { useAdminI18n } from '../messages';

const props = defineProps<{ total?: number; pageSize: number }>();
const { t } = useAdminI18n();
const summary = computed(() => {
  const { total, pageSize } = props;
  if (
    total === undefined ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1
  )
    return '';
  if (total === 0) return t('emptyPageTotal');
  return t('pageTotals', {
    total: String(total),
    pages: String(Math.ceil(total / pageSize)),
  });
});
</script>

<template>
  <span v-if="summary" class="admin-pagination__summary">{{ summary }}</span>
  <span v-else-if="$slots.default" class="admin-pagination__summary"
    ><slot
  /></span>
</template>
