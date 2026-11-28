<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElCheckbox, ElCheckboxGroup, ElInput } from 'element-plus';
import type { Permission } from '../rolesApi';
import {
  canTogglePermission,
  domainLabel,
  groupPermissions,
  localizedPermissionText,
  orphanPermissions,
} from '../permissionCatalog';

const props = withDefaults(
  defineProps<{
    modelValue: string[];
    catalog: Permission[];
    /** Permissions the current operator may newly grant. */
    heldPermissions: readonly string[];
    locale: string;
    readonly?: boolean;
    searchLabel: string;
    selectedCountLabel: (count: number) => string;
    groupSelectedLabel: (selected: number, total: number) => string;
    selectGroupLabel: string;
    clearGroupLabel: string;
    sensitiveLabel: string;
    ungivableHint: string;
    unknownMetaLabel: string;
    emptyLabel: string;
  }>(),
  { readonly: false },
);

const emit = defineEmits<{
  'update:modelValue': [value: string[]];
}>();

const query = ref('');
const collapsed = ref<Record<string, boolean>>({});
const touched = ref<Record<string, boolean>>({});

const catalogPlusOrphans = computed(() => [
  ...props.catalog,
  ...orphanPermissions(props.modelValue, props.catalog),
]);

const groups = computed(() =>
  groupPermissions(catalogPlusOrphans.value, query.value),
);

watch(
  [groups, query],
  () => {
    const searching = !!query.value.trim();
    groups.value.forEach((group, index) => {
      if (searching) {
        collapsed.value[group.domain] = false;
        return;
      }
      if (touched.value[group.domain]) return;
      if (!(group.domain in collapsed.value)) {
        const hasSelected = group.items.some((item) =>
          props.modelValue.includes(item.key),
        );
        // Default: expand first group and any group with current selections.
        collapsed.value[group.domain] = !(index === 0 || hasSelected);
      }
    });
  },
  { immediate: true },
);

function descriptionOf(item: Permission) {
  const text = localizedPermissionText(item.description, props.locale);
  if (text) return text;
  if (!props.catalog.some((entry) => entry.key === item.key))
    return props.unknownMetaLabel;
  return '';
}

function primaryLabel(item: Permission) {
  return descriptionOf(item) || item.key;
}

function isSelected(key: string) {
  return props.modelValue.includes(key);
}

function isDisabled(key: string) {
  if (props.readonly) return true;
  return !canTogglePermission(key, props.modelValue, props.heldPermissions);
}

function onGroupUpdate(value: string[]) {
  if (props.readonly) return;
  const next = value.filter(
    (key) =>
      props.heldPermissions.includes(key) || props.modelValue.includes(key),
  );
  emit('update:modelValue', [...new Set(next)]);
}

function selectGroup(items: Permission[]) {
  if (props.readonly) return;
  const next = new Set(props.modelValue);
  for (const item of items) {
    if (props.heldPermissions.includes(item.key)) next.add(item.key);
  }
  emit('update:modelValue', [...next]);
}

function clearGroup(items: Permission[]) {
  if (props.readonly) return;
  const keys = new Set(items.map((item) => item.key));
  emit(
    'update:modelValue',
    props.modelValue.filter((key) => !keys.has(key)),
  );
}

function groupSelectedCount(items: Permission[]) {
  return items.filter((item) => isSelected(item.key)).length;
}

function toggleGroup(domain: string) {
  collapsed.value[domain] = !collapsed.value[domain];
  touched.value[domain] = true;
}
</script>

<template>
  <div class="permission-selector" :data-readonly="readonly || undefined">
    <div class="permission-selector__toolbar">
      <ElInput
        v-model="query"
        clearable
        :placeholder="searchLabel"
        :aria-label="searchLabel"
        class="permission-selector__search"
      />
      <span class="permission-selector__count">{{
        selectedCountLabel(modelValue.length)
      }}</span>
    </div>
    <div v-if="!groups.length" class="org-muted permission-selector__empty">
      {{ emptyLabel }}
    </div>
    <div v-else class="permission-selector__groups">
      <section
        v-for="group in groups"
        :key="group.domain"
        class="permission-selector__group"
      >
        <header class="permission-selector__group-head">
          <button
            type="button"
            class="permission-selector__toggle"
            :aria-expanded="!collapsed[group.domain]"
            @click="toggleGroup(group.domain)"
          >
            <span class="permission-selector__chevron" aria-hidden="true">{{
              collapsed[group.domain] ? '▸' : '▾'
            }}</span>
            <strong>{{ domainLabel(group.domain, locale) }}</strong>
            <span class="org-muted">{{
              groupSelectedLabel(
                groupSelectedCount(group.items),
                group.items.length,
              )
            }}</span>
          </button>
          <div v-if="!readonly" class="permission-selector__group-actions">
            <button
              type="button"
              class="org-link-btn"
              :disabled="
                !group.items.some((item) => heldPermissions.includes(item.key))
              "
              @click="selectGroup(group.items)"
            >
              {{ selectGroupLabel }}
            </button>
            <button
              type="button"
              class="org-link-btn"
              :disabled="!groupSelectedCount(group.items)"
              @click="clearGroup(group.items)"
            >
              {{ clearGroupLabel }}
            </button>
          </div>
        </header>
        <ElCheckboxGroup
          v-show="!collapsed[group.domain]"
          class="permission-selector__list"
          :model-value="modelValue"
          :disabled="readonly"
          @update:model-value="onGroupUpdate(($event as string[]) || [])"
        >
          <div
            v-for="item in group.items"
            :key="item.key"
            class="permission-selector__item"
            :data-disabled="isDisabled(item.key) || undefined"
          >
            <ElCheckbox :value="item.key" :disabled="isDisabled(item.key)">
              <span class="permission-selector__item-body">
                <span class="permission-selector__item-title">
                  <span class="permission-selector__primary">{{
                    primaryLabel(item)
                  }}</span>
                  <span
                    v-if="item.sensitive"
                    class="permission-selector__sensitive"
                    >⚠ {{ sensitiveLabel }}</span
                  >
                </span>
                <span
                  v-if="descriptionOf(item)"
                  class="permission-selector__key"
                  >{{ item.key }}</span
                >
                <span
                  v-if="isDisabled(item.key) && !isSelected(item.key)"
                  class="permission-selector__hint"
                  >{{ ungivableHint }}</span
                >
              </span>
            </ElCheckbox>
          </div>
        </ElCheckboxGroup>
      </section>
    </div>
  </div>
</template>

<style scoped>
.permission-selector {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  flex: 1;
}
.permission-selector__toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.permission-selector__search {
  flex: 1;
  min-width: 180px;
  max-width: 360px;
}
.permission-selector__count {
  font-size: 13px;
  color: var(--auriga-muted);
}
.permission-selector__groups {
  overflow: auto;
  max-height: min(420px, 50vh);
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
  background: var(--auriga-surface);
}
.permission-selector__group + .permission-selector__group {
  border-top: 1px solid var(--auriga-border);
}
.permission-selector__group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  background: var(--admin-soft);
}
.permission-selector__toggle {
  appearance: none;
  border: 0;
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0;
  color: var(--auriga-text);
  cursor: pointer;
  font-size: 13px;
}
.permission-selector__chevron {
  width: 1em;
  color: var(--auriga-muted);
}
.permission-selector__group-actions {
  display: flex;
  gap: 10px;
  flex-shrink: 0;
}
.permission-selector__list {
  list-style: none;
  margin: 0;
  padding: 4px 0;
}
.permission-selector__item {
  padding: 6px 12px;
  min-height: 44px;
  display: flex;
  align-items: flex-start;
}
.permission-selector__item:hover {
  background: var(--auriga-surface-hover);
}
.permission-selector__item :deep(.el-checkbox) {
  width: 100%;
  height: auto;
  align-items: flex-start;
  margin-right: 0;
  white-space: normal;
}
.permission-selector__item :deep(.el-checkbox__label) {
  width: 100%;
  white-space: normal;
  line-height: 1.4;
}
.permission-selector__item-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.permission-selector__item-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.permission-selector__primary {
  font-size: 13px;
  color: var(--auriga-text);
  overflow-wrap: anywhere;
}
.permission-selector__key {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--auriga-muted);
  overflow-wrap: anywhere;
}
.permission-selector__sensitive {
  font-size: 12px;
  color: var(--auriga-warning, #d97706);
  font-weight: 600;
}
.permission-selector__hint {
  font-size: 12px;
  color: var(--auriga-muted);
}
.permission-selector__empty {
  padding: 12px;
}
</style>
