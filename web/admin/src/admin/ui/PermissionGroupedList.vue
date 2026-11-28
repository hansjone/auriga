<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Permission } from '../rolesApi';
import {
  domainLabel,
  groupPermissions,
  localizedPermissionText,
  orphanPermissions,
} from '../permissionCatalog';

const props = defineProps<{
  keys: string[];
  catalog: Permission[];
  locale: string;
  searchLabel: string;
  countLabel: (count: number) => string;
  sensitiveLabel: string;
  emptyLabel: string;
  unknownMetaLabel: string;
}>();

const query = ref('');
const collapsed = ref<Record<string, boolean>>({});
const touched = ref<Record<string, boolean>>({});

const items = computed(() => [
  ...props.catalog.filter((item) => props.keys.includes(item.key)),
  ...orphanPermissions(props.keys, props.catalog),
]);

const groups = computed(() => groupPermissions(items.value, query.value));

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
        // Default: expand first group only; search forces matches open above.
        collapsed.value[group.domain] = index !== 0;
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

function toggle(domain: string) {
  collapsed.value[domain] = !collapsed.value[domain];
  touched.value[domain] = true;
}
</script>

<template>
  <div class="permission-grouped-list">
    <div class="permission-grouped-list__toolbar">
      <input
        v-model="query"
        class="permission-grouped-list__search"
        type="search"
        :placeholder="searchLabel"
        :aria-label="searchLabel"
      />
      <span class="org-muted">{{ countLabel(keys.length) }}</span>
    </div>
    <p v-if="!keys.length" class="org-muted">{{ emptyLabel }}</p>
    <section
      v-for="group in groups"
      :key="group.domain"
      class="permission-grouped-list__group"
    >
      <button
        type="button"
        class="permission-grouped-list__toggle"
        :aria-expanded="!collapsed[group.domain]"
        @click="toggle(group.domain)"
      >
        <span aria-hidden="true">{{
          collapsed[group.domain] ? '▸' : '▾'
        }}</span>
        <strong>{{ domainLabel(group.domain, locale) }}</strong>
        <span class="org-muted">{{ group.items.length }}</span>
      </button>
      <ul v-show="!collapsed[group.domain]">
        <li v-for="item in group.items" :key="item.key">
          <div class="permission-grouped-list__row">
            <span class="permission-grouped-list__primary">{{
              primaryLabel(item)
            }}</span>
            <span
              v-if="item.sensitive"
              class="permission-grouped-list__sensitive"
              >⚠ {{ sensitiveLabel }}</span
            >
          </div>
          <p
            v-if="primaryLabel(item) !== item.key"
            class="permission-grouped-list__key"
          >
            {{ item.key }}
          </p>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.permission-grouped-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.permission-grouped-list__toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.permission-grouped-list__search {
  flex: 1;
  min-width: 160px;
  max-width: 320px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  background: var(--auriga-surface);
  color: var(--auriga-text);
}
.permission-grouped-list__group {
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
  overflow: hidden;
}
.permission-grouped-list__toggle {
  width: 100%;
  appearance: none;
  border: 0;
  background: var(--admin-soft);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  cursor: pointer;
  color: var(--auriga-text);
  font-size: 13px;
}
.permission-grouped-list ul {
  list-style: none;
  margin: 0;
  padding: 4px 0;
}
.permission-grouped-list li {
  padding: 8px 12px;
  border-top: 1px solid var(--auriga-border);
}
.permission-grouped-list__row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.permission-grouped-list__primary {
  font-size: 13px;
  color: var(--auriga-text);
  overflow-wrap: anywhere;
}
.permission-grouped-list__key {
  margin: 4px 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--auriga-muted);
  overflow-wrap: anywhere;
}
.permission-grouped-list__sensitive {
  font-size: 12px;
  color: var(--auriga-warning, #d97706);
  font-weight: 600;
}
</style>
