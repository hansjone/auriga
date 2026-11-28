<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { adminApi } from '../../admin/api';
import type { CatalogKind } from '../../admin/resourceCatalogUpload';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import ResourceAssignments from './ResourceAssignments.vue';
import ResourceDistributionRecords from './ResourceDistributionRecords.vue';

const props = defineProps<{
  kind: CatalogKind;
  member?: Awaited<ReturnType<typeof adminApi.membership>>;
  disabled?: boolean;
}>();
const emit = defineEmits<{ locked: [value: boolean] }>();
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });

type SubView = 'rules' | 'records';
const subView = ref<SubView>('rules');
const rulesLocked = ref(false);
const recordsLocked = ref(false);

watch(
  () => rulesLocked.value || recordsLocked.value,
  (v) => emit('locked', v),
);

watch(
  () => props.kind,
  () => {
    subView.value = 'rules';
  },
);

function selectSub(view: SubView) {
  if (props.disabled || rulesLocked.value || recordsLocked.value) return;
  subView.value = view;
}
</script>

<template>
  <section class="distribution-view" data-testid="distribution-view">
    <div
      class="org-segmented distribution-view__subs"
      role="tablist"
      :aria-label="t('distribution')"
    >
      <button
        type="button"
        class="org-segmented__link"
        role="tab"
        data-testid="distribution-sub-rules"
        :aria-selected="subView === 'rules'"
        :disabled="disabled || rulesLocked || recordsLocked"
        @click="selectSub('rules')"
      >
        {{ t('scopeRules') }}
      </button>
      <button
        type="button"
        class="org-segmented__link"
        role="tab"
        data-testid="distribution-sub-records"
        :aria-selected="subView === 'records'"
        :disabled="disabled || rulesLocked || recordsLocked"
        @click="selectSub('records')"
      >
        {{ t('instanceDistribution') }}
      </button>
    </div>

    <ResourceAssignments
      v-if="subView === 'rules'"
      :kind="kind"
      :member="member"
      :disabled="disabled"
      @locked="rulesLocked = $event"
    />
    <ResourceDistributionRecords
      v-else
      :kind="kind"
      :member="member"
      :disabled="disabled"
      @locked="recordsLocked = $event"
    />
  </section>
</template>

<style scoped>
.distribution-view {
  display: grid;
  gap: 12px;
}
.distribution-view__subs {
  justify-self: start;
  margin-bottom: 0;
}
.distribution-view__subs .org-segmented__link[aria-selected='true'] {
  background: var(--admin-blue-soft, var(--auriga-surface));
  color: var(--auriga-accent, var(--auriga-text));
  font-weight: 600;
}
</style>
