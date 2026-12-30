<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { ElButton, ElInput } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { useAdminI18n } from '../messages';
import { orgAdminApi, type Group, type GroupDepartment } from '../orgApi';
import { orgError } from '../useOrgActions';
import AdminFormDialog from './AdminFormDialog.vue';

const props = defineProps<{ group: Group; locked: boolean; error: string }>();
const emit = defineEmits<{
  close: [];
  denied: [message: string];
  change: [departments: GroupDepartment[], linked: boolean, names: string];
}>();
const { t } = useAdminI18n();
const query = ref('');
const loading = ref(true);
const loadError = ref('');
const items = shallowRef<GroupDepartment[]>([]);
const picked = ref<string[]>([]);
const selected = computed(() =>
  items.value.filter((d) => picked.value.includes(d.id) && !d.linked),
);
const visible = computed(() =>
  items.value.filter((d) =>
    d.name.toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
);
const duplicateNames = computed(() => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const d of items.value) {
    if (seen.has(d.name)) duplicates.add(d.name);
    seen.add(d.name);
  }
  return duplicates;
});
function change(rows: GroupDepartment[], linked: boolean) {
  const names = rows.map((d) =>
    duplicateNames.value.has(d.name) ? `${d.name} (${d.providerId})` : d.name,
  );
  emit('change', rows, linked, names.join('、'));
}
let active = true;
onBeforeUnmount(() => {
  active = false;
});
onMounted(load);
async function load() {
  loading.value = true;
  loadError.value = '';
  try {
    const result = await orgAdminApi.groupDepartments(props.group.id);
    if (active) items.value = result.items;
  } catch (e) {
    if (!active) return;
    loadError.value = orgError(e, t);
    if (isApiError(e) && (e.status === 401 || e.status === 403))
      emit('denied', loadError.value);
  } finally {
    if (active) loading.value = false;
  }
}
</script>

<template>
  <AdminFormDialog
    open
    :title="t('addByDepartment') + ' · ' + group.name"
    width="580px"
    :locked="locked"
    @close="emit('close')"
  >
    <p class="org-muted">{{ t('departmentHint') }}</p>
    <p v-if="error" role="alert" class="org-error">{{ error }}</p>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <div v-else-if="loadError" role="alert" class="org-error">
      {{ loadError }}
      <ElButton :disabled="locked" @click="load">{{ t('retry') }}</ElButton>
    </div>
    <p v-else-if="!items.length" role="status">{{ t('departmentsEmpty') }}</p>
    <template v-else>
      <ElInput
        v-model="query"
        clearable
        :disabled="locked"
        :aria-label="t('searchDepartment')"
        :placeholder="t('searchDepartment')"
      />
      <p v-if="!visible.length" role="status">{{ t('noDepartmentMatch') }}</p>
      <div v-else class="departments">
        <div v-for="d in visible" :key="d.id" class="department">
          <label>
            <input
              v-if="!d.linked"
              v-model="picked"
              type="checkbox"
              :value="d.id"
              :disabled="
                locked || (picked.length >= 200 && !picked.includes(d.id))
              "
            />
            <span v-else class="org-attr-tag">{{ t('departmentLinked') }}</span>
            <span>
              <strong>{{ d.name }}</strong>
              <small v-if="duplicateNames.has(d.name)"
                >{{ t('source') }} · {{ d.providerId }}</small
              >
              <small>{{
                t('departmentSize', { count: String(d.memberCount) })
              }}</small>
            </span>
          </label>
          <ElButton
            v-if="d.linked"
            link
            type="danger"
            :disabled="locked"
            @click="change([d], false)"
            >{{ t('unlinkDepartment') }}</ElButton
          >
        </div>
      </div>
      <p v-if="picked.length >= 200" role="status">
        {{ t('departmentLimit') }}
      </p>
    </template>
    <template #footer>
      <ElButton :disabled="locked" @click="emit('close')">{{
        t('cancel')
      }}</ElButton>
      <ElButton
        type="primary"
        :disabled="locked || !selected.length"
        @click="change(selected, true)"
      >
        {{ t('linkDepartments', { count: String(selected.length) }) }}
      </ElButton>
    </template>
  </AdminFormDialog>
</template>

<style scoped>
.departments {
  max-height: 42vh;
  overflow: auto;
  margin-top: 12px;
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
}
.department,
label {
  display: flex;
  align-items: center;
  gap: 10px;
}
.department {
  padding: 10px 12px;
}
.department + .department {
  border-top: 1px solid var(--auriga-border);
}
label {
  flex: 1;
  overflow-wrap: anywhere;
}
label:has(input:enabled) {
  cursor: pointer;
}
input {
  accent-color: var(--auriga-accent);
  margin: 0;
}
small {
  display: block;
  margin-top: 3px;
  color: var(--auriga-muted);
  font-size: 12px;
}
</style>
