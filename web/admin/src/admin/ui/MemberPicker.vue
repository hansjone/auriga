<script setup lang="ts">
/* global Event */
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { ElButton, ElInput } from 'element-plus';
import { isApiError, type Member } from '@auriga/shared';
import { useAdminI18n } from '../messages';
import { orgAdminApi, ORG_PAGE_SIZE_OPTIONS } from '../orgApi';
import { useCursorList } from '../useCursorList';
import { orgError } from '../useOrgActions';
import AdminPagination from './AdminPagination.vue';

const props = defineProps<{
  disabled?: boolean;
  multiple?: boolean;
  groupId?: string;
  addedIds?: string[];
}>();
const selected = defineModel<Member[]>({ required: true });
const emit = defineEmits<{
  denied: [message: string];
  ready: [value: boolean];
}>();
const { t, state } = useAdminI18n();
const name = useId();
const query = ref('');
const pageSize = ref(20);
const waiting = ref(false);
const selectedIds = computed(() => new Set(selected.value.map((m) => m.id)));
const {
  items,
  total,
  loading,
  error,
  clear,
  load,
  cursor,
  history,
  nextCursor,
} = useCursorList<Member>(
  (c) =>
    orgAdminApi.members(c, pageSize.value, query.value.trim() || undefined),
  (e) => {
    const message = orgError(e, t);
    if (isApiError(e) && (e.status === 401 || e.status === 403)) {
      selected.value = [];
      emit('denied', message);
    }
    return message;
  },
);
const page = computed(() => history.value.length + 1);
const ready = computed(() => !waiting.value && !loading.value && !error.value);
watch(ready, (value) => emit('ready', value), { flush: 'sync' });

function joined(m: Member) {
  return (
    !!props.groupId &&
    (m.groupIds.includes(props.groupId) || props.addedIds?.includes(m.id))
  );
}
function remove(id: string) {
  if (!props.disabled)
    selected.value = selected.value.filter((m) => m.id !== id);
}
function choose(m: Member) {
  if (props.disabled || !ready.value || joined(m)) return;
  if (selectedIds.value.has(m.id)) remove(m.id);
  else selected.value = props.multiple ? [...selected.value, m] : [m];
}

// Keep the failed destination so retry follows the same opaque cursor.
let destination: string | undefined;
let direction: 'next' | 'previous' | undefined;
async function fetchPage(target?: string, move?: typeof direction) {
  destination = target;
  direction = move;
  const previous = cursor.value;
  if (!(await load(target))) return;
  if (move === 'next') history.value.push(previous);
  if (move === 'previous') history.value.pop();
  const blocked = new Set(items.value.filter(joined).map((m) => m.id));
  if (selected.value.some((m) => blocked.has(m.id)))
    selected.value = selected.value.filter((m) => !blocked.has(m.id));
}
let timer: ReturnType<typeof setTimeout> | undefined;
function onEnter(event: Event) {
  if ('isComposing' in event && event.isComposing) return;
  event.preventDefault();
  search();
}
function search() {
  globalThis.clearTimeout(timer);
  clear();
  void fetchPage();
  waiting.value = false;
}
watch(
  query,
  (value) => {
    globalThis.clearTimeout(timer);
    if (!value.trim()) return search();
    waiting.value = true;
    clear();
    timer = setTimeout(search, 280);
  },
  { flush: 'sync' },
);
onMounted(search);
onBeforeUnmount(() => globalThis.clearTimeout(timer));
</script>

<template>
  <div class="member-picker">
    <div class="member-picker__search">
      <ElInput
        v-model="query"
        :aria-label="t('searchMembers')"
        clearable
        :placeholder="t('memberQueryHint')"
        :disabled="disabled"
        @keydown.enter="onEnter"
      />
      <ElButton native-type="button" :disabled="disabled" @click="search">{{
        t('searchMembers')
      }}</ElButton>
    </div>
    <div v-if="selected.length" class="member-picker__chosen">
      <span role="status">{{
        t('pickedMembers', { count: String(selected.length) })
      }}</span>
      <button
        v-for="m in selected"
        :key="m.id"
        type="button"
        :disabled="disabled"
        :aria-label="
          t('unpickMember', { name: m.displayName, detail: m.email || m.id })
        "
        @click="remove(m.id)"
      >
        {{ m.displayName }} ({{ m.email || m.id }}) ×
      </button>
    </div>
    <div v-if="error" class="org-error" role="alert">
      {{ t('optionsFailed') }} {{ error }}
      <ElButton
        native-type="button"
        :disabled="disabled"
        @click="fetchPage(destination, direction)"
        >{{ t('reloadOptions') }}</ElButton
      >
    </div>
    <div v-else-if="!ready" role="status">{{ t('loading') }}</div>
    <template v-else>
      <div
        class="member-picker__rows"
        role="group"
        :aria-label="t('sectionMembers')"
      >
        <div v-if="!items.length" role="status">
          {{ query.trim() ? t('memberNoMatch') : t('empty') }}
        </div>
        <label
          v-for="m in items"
          :key="m.id"
          :class="{ picked: selectedIds.has(m.id) }"
        >
          <input
            :type="multiple ? 'checkbox' : 'radio'"
            :name="name"
            :value="m.id"
            :checked="selectedIds.has(m.id)"
            :disabled="disabled || joined(m)"
            @change="choose(m)"
          />
          <span
            >{{ m.displayName }}<small>{{ m.email || m.id }}</small></span
          >
          <small v-if="m.status !== 'active'">{{ state(m.status) }}</small>
          <small v-if="joined(m)">{{ t('alreadyJoined') }}</small>
        </label>
      </div>
      <AdminPagination
        :loading="disabled"
        :can-previous="!!history.length"
        :can-next="!!nextCursor"
        :total="total"
        :item-count="items.length"
        :page="page"
        :page-size="pageSize"
        :page-size-options="[...ORG_PAGE_SIZE_OPTIONS]"
        :summary="t('pageItems', { count: String(items.length) })"
        :page-size-label="t('pageSize')"
        :page-label="t('pageNumber', { page: String(page) })"
        :previous-label="t('previous')"
        :next-label="t('next')"
        @previous="fetchPage(history.at(-1), 'previous')"
        @next="fetchPage(nextCursor, 'next')"
        @update:page-size="
          pageSize = $event;
          search();
        "
      />
    </template>
  </div>
</template>

<style scoped>
.member-picker {
  min-width: 0;
  font-size: 14px;
  color: var(--auriga-text);
}
.member-picker__search,
.member-picker__chosen,
.member-picker__rows label {
  display: flex;
  align-items: center;
  gap: 8px;
}
.member-picker__search,
.member-picker__chosen {
  margin-bottom: 10px;
}
.member-picker__search .el-input {
  min-width: 0;
}
.member-picker__chosen {
  flex-wrap: wrap;
  max-height: 6rem;
  overflow: auto;
  padding: 4px;
  font-size: 13px;
}
.member-picker__chosen button {
  color: inherit;
  background: var(--auriga-field-hover);
  border: 1px solid var(--auriga-border-strong);
  border-radius: 6px;
  padding: 3px 8px;
  font: inherit;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.member-picker__rows {
  max-height: min(32vh, 280px);
  overflow: auto;
  border: 1px solid var(--auriga-border);
  border-radius: 8px 8px 0 0;
}
.member-picker__rows label,
.member-picker__rows [role='status'] {
  padding: 7px 10px;
}
.member-picker__rows label {
  cursor: pointer;
}
.member-picker__rows label + label {
  border-top: 1px solid var(--auriga-border);
}
.member-picker__rows label:has(:disabled) {
  cursor: default;
  color: var(--auriga-muted);
}
.member-picker__rows label:hover {
  background: var(--auriga-field-hover);
}
.member-picker__rows .picked {
  background: var(--auriga-surface-active, var(--auriga-field-hover));
}
.member-picker__rows input {
  accent-color: var(--auriga-accent);
}
.member-picker__rows span {
  flex: 1;
  overflow-wrap: anywhere;
}
.member-picker__rows small {
  display: block;
  color: var(--auriga-text-secondary, var(--auriga-muted));
  font-size: 12px;
}
</style>
