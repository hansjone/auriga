<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { isApiError } from '@auriga/shared';
import { useI18n } from 'vue-i18n';
import { maxInstallTargets } from '../../admin/resourceInstallApi';
import { ElButton } from 'element-plus';
import { adminApi } from '../../admin/api';
import { orgAdminApi, type Group } from '../../admin/orgApi';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import AdminPagination from '../../admin/ui/AdminPagination.vue';

const props = defineProps<{
  kind: 'groups' | 'members';
  permissions: string[];
  locked: boolean;
}>();
const emit = defineEmits<{ denied: [] }>();
const selected = defineModel<string[]>({ required: true });
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });
const groups = props.kind === 'groups';
const permission = groups ? 'org.groups.read' : 'org.members.read';
const allowed = computed(() => props.permissions.includes(permission));
const placeholder = computed(() =>
  t(groups ? 'installFindGroup' : 'installFindMember'),
);
const query = ref('');
const labels = ref(new Map<string, string>());
const ids = ref<string[]>([]);
const limit = 10;
const index = ref(0);
const cursors = ref<string[]>([]);
const loading = ref(false);
const error = ref('');
let epoch = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

const matches = computed(() =>
  groups
    ? ids.value.filter((id) =>
        labels.value
          .get(id)
          ?.toLowerCase()
          .includes(query.value.trim().toLowerCase()),
      )
    : ids.value,
);
const visible = computed(() =>
  groups
    ? matches.value.slice(index.value * limit, (index.value + 1) * limit)
    : matches.value,
);
const more = computed(() =>
  groups
    ? (index.value + 1) * limit < matches.value.length
    : !!cursors.value[index.value],
);

function groupPath(group: Group, byId: Map<string, Group>) {
  const parts = [group.name];
  const seen = new Set([group.id]);
  let parent = group.parentId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const item = byId.get(parent);
    if (!item) break;
    parts.unshift(item.name);
    parent = item.parentId;
  }
  return parts.join(' / ');
}
function accessDenied(e: unknown) {
  return isApiError(e) && (e.status === 401 || e.status === 403);
}

// Invalidate both the paginated search and independent off-page lookups.
// Do not turn an access failure into an edit that removes existing grants.
function dispose() {
  disposed = true;
  ++epoch;
  globalThis.clearTimeout(timer);
  labels.value.clear();
  ids.value = [];
  cursors.value = [];
  query.value = '';
}
function denyDirectory() {
  if (disposed) return;
  dispose();
  emit('denied');
}
watch(allowed, (canRead) => {
  if (!canRead) denyDirectory();
  else void start();
});
async function load() {
  globalThis.clearTimeout(timer);
  if (disposed || !allowed.value) return;
  const token = ++epoch;
  loading.value = true;
  error.value = '';
  ids.value = [];
  try {
    if (groups) {
      const { items } = await orgAdminApi.groups();
      if (token !== epoch) return;
      const byId = new Map(items.map((g) => [g.id, g]));
      for (const g of items) labels.value.set(g.id, groupPath(g, byId));
      ids.value = items.map((g) => g.id);
    } else {
      const page = await orgAdminApi.members(
        cursors.value[index.value - 1],
        limit,
        query.value.trim() || undefined,
      );
      if (token !== epoch) return;
      cursors.value.length = index.value;
      if (page.nextCursor) cursors.value.push(page.nextCursor);
      ids.value = page.items
        .filter((m) => m.status === 'active')
        .map((m) => {
          labels.value.set(
            m.id,
            m.email ? m.displayName + ' · ' + m.email : m.displayName || m.id,
          );
          return m.id;
        });
    }
  } catch (e) {
    if (accessDenied(e)) return denyDirectory();
    if (token === epoch) error.value = resourceOperationError(e, t);
  } finally {
    if (token === epoch) loading.value = false;
  }
}
function changePage(delta: number) {
  index.value += delta;
  if (!groups) void load();
}
watch(
  query,
  () => {
    index.value = 0;
    if (groups || disposed) return;
    ++epoch;
    ids.value = [];
    cursors.value = [];
    error.value = '';
    loading.value = true;
    globalThis.clearTimeout(timer);
    if (!query.value.trim()) void load();
    else timer = setTimeout(load, 300);
  },
  { flush: 'sync' },
);

// Resolve existing off-page grants without scanning the entire member directory.
async function resolveNames() {
  for (const id of [...selected.value]) {
    if (disposed || !allowed.value) return;
    if (labels.value.has(id) || !selected.value.includes(id)) continue;
    try {
      const member = await adminApi.member(id);
      if (
        !disposed &&
        allowed.value &&
        member.id === id &&
        selected.value.includes(id)
      )
        labels.value.set(id, member.displayName || member.email || id);
    } catch (e) {
      if (accessDenied(e)) return denyDirectory();
    }
  }
}
async function start() {
  await load();
  if (!groups) void resolveNames();
}
onMounted(start);
onBeforeUnmount(dispose);
</script>
<template>
  <section class="picker" :data-picker="kind">
    <header>
      <strong>{{ t(groups ? 'installGroup' : 'installMember') }}</strong
      ><span>{{ t('installChosen', { count: selected.length }) }}</span>
    </header>
    <div v-if="allowed && selected.length" class="chosen">
      <button
        v-for="id in selected"
        :key="id"
        type="button"
        :title="id"
        :disabled="locked"
        :aria-label="t('installRemove', { name: labels.get(id) || id })"
        @click="selected = selected.filter((item) => item !== id)"
      >
        {{ labels.get(id) || id }}
        <span aria-hidden="true">×</span>
      </button>
    </div>
    <p v-if="!allowed">{{ t('installNeed', { permission }) }}</p>
    <template v-else>
      <input
        v-model="query"
        type="search"
        :aria-label="placeholder"
        :placeholder="placeholder"
        :disabled="locked"
        @keydown.enter.prevent="!groups && load()"
      />
      <p v-if="loading" role="status">{{ t('loading') }}</p>
      <div v-else-if="error" role="alert">
        {{ error }}
        <ElButton size="small" @click="load">{{ t('retryAction') }}</ElButton>
      </div>
      <div v-else class="options">
        <p v-if="selected.length >= maxInstallTargets" role="status">
          {{ t('installLimit', { count: maxInstallTargets }) }}
        </p>
        <label v-for="id in visible" :key="id" :title="id">
          <input
            v-model="selected"
            type="checkbox"
            :value="id"
            :disabled="
              locked ||
              (selected.length >= maxInstallTargets && !selected.includes(id))
            "
          />
          {{ labels.get(id) }}
        </label>
        <p v-if="!visible.length">{{ t('installNoResults') }}</p>
      </div>
      <AdminPagination
        :loading="loading || locked"
        :show-page-size="false"
        :page="index + 1"
        :can-previous="index > 0"
        :can-next="more"
        :previous-label="t('previous')"
        :next-label="t('next')"
        @previous="changePage(-1)"
        @next="changePage(1)"
      />
    </template>
  </section>
</template>
<style scoped>
.picker {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
  overflow-wrap: anywhere;
}
header,
.chosen {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
}
header span,
p {
  color: var(--auriga-muted);
  margin: 0;
}
.chosen,
.options {
  max-height: 15rem;
  overflow: auto;
}
.chosen button {
  font: inherit;
  background: var(--auriga-field-hover);
  border: 1px solid var(--auriga-border-strong);
  color: inherit;
  border-radius: 6px;
  overflow-wrap: anywhere;
  cursor: pointer;
  max-width: 100%;
  height: auto;
  white-space: normal;
  padding-block: 4px;
}
.chosen button:disabled {
  cursor: default;
}
.options label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px;
  cursor: pointer;
}
.options label:hover {
  background: var(--auriga-field-hover);
}
input[type='search'] {
  background: var(--auriga-field-bg);
  border: 1px solid var(--auriga-border-strong);
  color: inherit;
  border-radius: 6px;
  padding: 8px;
  min-width: 0;
  font: inherit;
}
</style>
