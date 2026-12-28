<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { orgApi } from '../../api';
import { orgAdminApi, type Group } from '../../admin/orgApi';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { desktopMessages } from './desktopMessages';
import type { Scope } from './desktopRules';

const props = defineProps<{
  scope: Scope;
  tenant: { id: string; name: string };
  canGroup: boolean;
}>();
const target = defineModel<{ id: string; name: string }>({ required: true });
const { t } = useI18n({ useScope: 'local', messages: desktopMessages });
const options = shallowRef<{ id: string; name: string }[]>([]);
const selectedId = computed({
  get: () => target.value.id,
  set: (id: string) => {
    target.value = options.value.find((item) => item.id === id) ?? {
      id: '',
      name: '',
    };
  },
});
const query = ref('');
const next = ref<string>();
const pages = ref<(string | undefined)[]>([undefined]);
const loading = ref(false);
const error = ref('');
let epoch = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function groupOptions(groups: Group[]) {
  const byId = new Map(groups.map((g) => [g.id, g]));
  return groups.map((group) => {
    const seen = new Set([group.id]);
    const parts = [group.name];
    let parent = group.parentId;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const item = byId.get(parent);
      if (!item) break;
      parts.unshift(item.name);
      parent = item.parentId;
    }
    return { id: group.id, name: parts.join(' / ') };
  });
}
function reset() {
  globalThis.clearTimeout(timer);
  ++epoch;
  options.value = [];
  next.value = undefined;
  error.value = '';
  target.value = props.scope === 'tenant' ? props.tenant : { id: '', name: '' };
}
async function load() {
  reset();
  const id = epoch;
  loading.value = true;
  try {
    if (props.scope === 'group' && props.canGroup) {
      const page = await orgAdminApi.groups();
      if (id === epoch) options.value = groupOptions(page.items);
    } else if (props.scope === 'member') {
      const page = await orgApi.listMembers({
        limit: 50,
        status: 'active',
        cursor: pages.value.at(-1),
        q: query.value.trim() || undefined,
      });
      if (id !== epoch) return;
      options.value = page.items.map((m) => ({
        id: m.id,
        name: [m.displayName, m.email].filter(Boolean).join(' · ') || m.id,
      }));
      next.value = page.nextCursor;
    }
  } catch (e) {
    if (id === epoch) error.value = resourceOperationError(e, t);
  } finally {
    if (id === epoch) loading.value = false;
  }
}
function search() {
  pages.value = [undefined];
  void load();
}
watch(
  () => props.scope,
  () => {
    query.value = '';
    search();
  },
  { immediate: true },
);
watch(query, () => {
  if (props.scope !== 'member') return;
  reset();
  loading.value = true;
  if (!query.value.trim()) search();
  else timer = setTimeout(search, 300);
});
onBeforeUnmount(() => {
  ++epoch;
  globalThis.clearTimeout(timer);
});
</script>

<template>
  <strong v-if="scope === 'tenant'">{{ tenant.name }}</strong>
  <p v-else-if="scope === 'group' && !canGroup" role="alert">
    {{ t('readGroups') }}
  </p>
  <div v-else class="targets">
    <div v-if="scope === 'member'" class="search">
      <input
        v-model="query"
        type="search"
        data-testid="member-query"
        :aria-label="t('searchMember')"
        :placeholder="t('searchMember')"
        @keydown.enter.prevent="search"
      />
      <ElButton @click="search">{{ t('find') }}</ElButton>
    </div>
    <select
      v-model="selectedId"
      :aria-label="t(scope === 'member' ? 'targetMember' : 'targetGroup')"
      :data-testid="'desktop-' + scope"
      :disabled="loading || !!error"
    >
      <option value="" disabled>
        {{
          loading
            ? t('loading')
            : !options.length && scope === 'member'
              ? t('noMembers')
              : t('selectTarget')
        }}
      </option>
      <option v-for="item in options" :key="item.id" :value="item.id">
        {{ item.name }}
      </option>
    </select>
    <small v-if="scope === 'group'">{{ t('direct') }}</small>
    <div v-else-if="pages.length > 1 || next" class="search">
      <ElButton
        size="small"
        :disabled="loading || pages.length === 1"
        @click="
          pages.pop();
          load();
        "
        >{{ t('previousPage') }}</ElButton
      >
      {{ t('pageNumber', { page: pages.length }) }}
      <ElButton
        size="small"
        :disabled="loading || !next"
        data-testid="member-next"
        @click="
          pages.push(next);
          load();
        "
        >{{ t('nextPage') }}</ElButton
      >
    </div>
    <p v-if="error" role="alert">
      {{ error }} <ElButton @click="load">{{ t('retryAction') }}</ElButton>
    </p>
  </div>
</template>
<style scoped>
.targets {
  display: grid;
  min-width: 0;
  gap: 6px;
}
.search {
  display: flex;
  align-items: center;
  gap: 8px;
}
.search input {
  flex: 1;
  min-width: 0;
}
small {
  color: var(--auriga-muted);
}
</style>
