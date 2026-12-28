<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { ElButton, ElOption, ElSelect } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { useAdminI18n } from '../messages';
import { orgAdminApi, type Group } from '../orgApi';
import { orgError } from '../useOrgActions';

const props = defineProps<{ multiple?: boolean; disabled?: boolean }>();
const selected = defineModel<string[]>({ required: true });
const emit = defineEmits<{
  denied: [message: string];
  ready: [value: boolean];
  selectedPath: [value: { id: string; label: string } | undefined];
}>();
const { t } = useAdminI18n();
const groups = shallowRef<Group[]>([]);
const loading = ref(false);
const error = ref('');
let alive = true;

const options = computed(() => {
  const byId = new Map(groups.value.map((g) => [g.id, g]));
  return groups.value.map((group) => {
    const seen = new Set<string>();
    const path: string[] = [];
    let node: Group | undefined = group;
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      path.unshift(node.name);
      node = node.parentId ? byId.get(node.parentId) : undefined;
    }
    return { id: group.id, label: path.join(' / ') };
  });
});

async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  emit('ready', false);
  try {
    const result = await orgAdminApi.groups();
    if (!alive) return;
    groups.value = result.items;
    emit('ready', true);
  } catch (e) {
    if (!alive) return;
    error.value = orgError(e, t);
    if (isApiError(e) && (e.status === 401 || e.status === 403)) {
      selected.value = [];
      emit('denied', error.value);
    }
  } finally {
    if (alive) loading.value = false;
  }
}
function update(value: string | string[] | undefined) {
  const ids = Array.isArray(value) ? value : value ? [value] : [];
  selected.value = ids;
  if (!props.multiple)
    emit(
      'selectedPath',
      options.value.find((item) => item.id === ids[0]),
    );
}
onMounted(load);
onBeforeUnmount(() => {
  alive = false;
});
</script>

<template>
  <div class="group-picker">
    <div v-if="error" class="org-error" role="alert">
      {{ t('optionsFailed') }} {{ error }}
      <ElButton native-type="button" :disabled="disabled" @click="load">{{
        t('reloadOptions')
      }}</ElButton>
    </div>
    <ElSelect
      v-else
      :model-value="props.multiple ? selected : selected[0]"
      :multiple="multiple"
      filterable
      clearable
      :aria-label="t('groupQueryHint')"
      :placeholder="t('groupQueryHint')"
      :loading="loading"
      :loading-text="t('loading')"
      :no-data-text="t('empty')"
      :disabled="disabled || loading"
      @update:model-value="update"
    >
      <ElOption
        v-for="option in options"
        :key="option.id"
        :value="option.id"
        :label="option.label"
      />
    </ElSelect>
    <small>{{ t('directGroupMembers') }}</small>
  </div>
</template>

<style scoped>
.group-picker {
  min-width: 0;
}
.group-picker small {
  display: block;
  margin-top: 4px;
  color: var(--auriga-muted);
  font-size: 12px;
}
</style>
