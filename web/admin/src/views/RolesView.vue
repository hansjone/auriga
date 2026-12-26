<script setup lang="ts">
import OrgAuditLink from '../admin/OrgAuditLink.vue';
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import {
  ElButton,
  ElTable,
  ElTableColumn,
  ElInput,
  ElForm,
  ElFormItem,
  ElSelect,
} from 'element-plus';
import { ApiError, isApiError } from '@auriga/shared';
import { orgApi } from '../api';
import { adminApi } from '../admin/api';
import { orgAdminApi } from '../admin/orgApi';
import {
  rolesApi,
  type Role,
  type RoleInput,
  type Permission,
  type RoleBinding,
  type BindingSubject,
} from '../admin/rolesApi';
import { useOrgActions, orgError } from '../admin/useOrgActions';
import { hasPermission } from '../admin/permissions';
import { useCursorList } from '../admin/useCursorList';
import { useAdminI18n } from '../admin/messages';
import {
  domainLabel,
  groupPermissions,
  localizedPermissionText,
} from '../admin/permissionCatalog';
import ActionConfirm from '../admin/ActionConfirm.vue';
import OrgModuleShell from '../admin/ui/OrgModuleShell.vue';
import AdminTableToolbar from '../admin/ui/AdminTableToolbar.vue';
import AdminEntityCell from '../admin/ui/AdminEntityCell.vue';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';
import AdminFormDialog from '../admin/ui/AdminFormDialog.vue';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import PermissionSelector from '../admin/ui/PermissionSelector.vue';
import PermissionGroupedList from '../admin/ui/PermissionGroupedList.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import { ORG_PAGE_LIMIT_MAX, ORG_PAGE_SIZE_OPTIONS } from '../admin/orgApi';

const { t, locale } = useAdminI18n();
const viewMode = ref<'roles' | 'catalog'>('roles');
const catalogQuery = ref('');
const catalogDomain = ref('');
const bindingPageSize = ref(20);
const detailTab = ref<'basic' | 'permissions' | 'bindings'>('basic');
const grantOpen = ref(false);
const editorStep = ref<1 | 2>(1);
const discardPending = ref(false);
const subjectLabels = ref<Record<string, string>>({});
const access = useOrgActions('org.roles.read', 'org.roles.write', t);
const { permissions, canRead, canWrite, busy, locked, pending, error, notice } =
  access;
const canGrant = computed(
  () => canRead.value && hasPermission(permissions.value, 'org.roles.grant'),
);
const roles = shallowRef<Role[]>([]);
const catalog = shallowRef<Permission[]>([]);
const loading = ref(false);
const catalogLoading = ref(false);
const catalogError = ref('');
const catalogReady = ref(false);
const selected = shallowRef<Role>();
const detailLoading = ref(false);
const editor = ref(false);
const editTarget = shallowRef<Role>();
const key = ref('');
const nameEn = ref('');
const nameZh = ref('');
const descriptionEn = ref('');
const descriptionZh = ref('');
const editPermissions = ref<string[]>([]);
const subjectType = ref<'member' | 'group'>('member');
const subjectId = ref('');
const query = ref('');
let listVersion = 0;
let detailVersion = 0;
let catalogVersion = 0;
const disabled = computed(
  () => loading.value || detailLoading.value || locked.value,
);
function text(value: Role['name'] | undefined) {
  return locale.value.startsWith('zh')
    ? value?.zh || value?.['zh-CN'] || value?.en || ''
    : value?.[locale.value] || value?.en || '';
}
function forbidden() {
  return new ApiError({
    status: 403,
    code: 'common.forbidden',
    title: t('forbidden'),
  });
}
function failure(e: unknown) {
  const message = orgError(e, t);
  error.value = message;
  if (isApiError(e) && (e.status === 401 || e.status === 403))
    permissions.value = [];
  return message;
}
const bindings = useCursorList<RoleBinding>(
  (cursor) =>
    selected.value
      ? rolesApi.bindings(selected.value.id, cursor, bindingPageSize.value)
      : Promise.resolve({ items: [] }),
  failure,
);
const {
  items: bindingItems,
  loading: bindingLoading,
  error: bindingError,
  history: bindingHistory,
  nextCursor: bindingNext,
} = bindings;
const candidateRead = computed(() =>
  hasPermission(
    permissions.value,
    subjectType.value === 'member' ? 'org.members.read' : 'org.groups.read',
  ),
);
const candidates = useCursorList<{ id: string; label: string }>(
  async (cursor) => {
    if (!(await access.authorize())) return { items: [] };
    if (!canGrant.value || !candidateRead.value) return { items: [] };
    if (subjectType.value === 'group') {
      const items = (await orgAdminApi.groups()).items.map((group) => ({
        id: group.id,
        label: group.name,
      }));
      rememberSubjectLabels(items);
      return { items };
    }
    const result = await orgApi.listMembers({
      q: query.value.trim() || undefined,
      status: 'active',
      limit: bindingPageSize.value,
      cursor,
    });
    const items = result.items
      .filter((member) => member.status === 'active')
      .map((member) => ({
        id: member.id,
        label: `${member.displayName} (${member.email || member.id})`,
      }));
    rememberSubjectLabels(
      items.map((item) => ({ id: item.id, label: item.label.split(' (')[0]! })),
    );
    return { ...result, items };
  },
  failure,
);
const {
  items: candidateItems,
  loading: candidateLoading,
  error: candidateError,
  history: candidateHistory,
  nextCursor: candidateNext,
} = candidates;
const candidateOptions = computed(() =>
  candidateItems.value.map((item) => ({ value: item.id, label: item.label })),
);
const subjectTypes = computed(() => [
  { value: 'member', label: t('memberSubject') },
  { value: 'group', label: t('groupSubject') },
]);
function clearCandidates() {
  candidates.clear();
  subjectId.value = '';
}
function clearDetail() {
  ++detailVersion;
  selected.value = undefined;
  detailLoading.value = false;
  detailTab.value = 'basic';
  grantOpen.value = false;
  bindings.clear();
  clearCandidates();
  editor.value = false;
  editorStep.value = 1;
  editTarget.value = undefined;
  key.value = '';
  nameEn.value = '';
  nameZh.value = '';
  descriptionEn.value = '';
  descriptionZh.value = '';
  editPermissions.value = [];
}
function clearAll() {
  ++listVersion;
  ++catalogVersion;
  roles.value = [];
  catalog.value = [];
  catalogReady.value = false;
  loading.value = false;
  catalogLoading.value = false;
  subjectLabels.value = {};
  clearDetail();
}
watch(canRead, (allowed) => {
  if (!allowed) clearAll();
});
watch(canGrant, (allowed) => {
  if (!allowed) clearCandidates();
});
watch(candidateRead, (allowed) => {
  if (!allowed) clearCandidates();
});
watch(subjectType, clearCandidates);
watch(query, clearCandidates);
watch(bindingItems, () => {
  void enrichBindingLabels();
});
onBeforeUnmount(clearAll);
onMounted(() => void refresh());

async function refresh() {
  if (locked.value) return;
  const oldId = selected.value?.id;
  const request = ++listVersion;
  const catalogRequest = ++catalogVersion;
  clearDetail();
  roles.value = [];
  catalog.value = [];
  catalogReady.value = false;
  catalogError.value = '';
  error.value = '';
  loading.value = true;
  catalogLoading.value = true;
  try {
    if (
      !(await access.authorize()) ||
      !access.isAlive() ||
      request !== listVersion
    )
      return;
    const [roleResult, permissionResult] = await Promise.allSettled([
      rolesApi.list(),
      rolesApi.permissions(),
    ]);
    if (
      !access.isAlive() ||
      request !== listVersion ||
      catalogRequest !== catalogVersion
    )
      return;
    if (roleResult.status === 'fulfilled') roles.value = roleResult.value.items;
    else failure(roleResult.reason);
    if (permissionResult.status === 'fulfilled') {
      catalog.value = permissionResult.value.items;
      catalogReady.value = true;
    } else catalogError.value = failure(permissionResult.reason);
    if (!canRead.value) return;
    const previous = roles.value.find((role) => role.id === oldId);
    if (previous) await select(previous);
  } catch (e) {
    if (access.isAlive() && request === listVersion) failure(e);
  } finally {
    if (access.isAlive() && request === listVersion) {
      loading.value = false;
      catalogLoading.value = false;
    }
  }
}
async function retryCatalog() {
  if (disabled.value || catalogLoading.value) return;
  const request = ++catalogVersion;
  catalogLoading.value = true;
  catalogReady.value = false;
  catalog.value = [];
  catalogError.value = '';
  error.value = '';
  try {
    if (
      !(await access.authorize()) ||
      !access.isAlive() ||
      request !== catalogVersion
    )
      return;
    const result = await rolesApi.permissions();
    if (access.isAlive() && request === catalogVersion) {
      catalog.value = result.items;
      catalogReady.value = true;
    }
  } catch (e) {
    if (access.isAlive() && request === catalogVersion)
      catalogError.value = failure(e);
  } finally {
    if (access.isAlive() && request === catalogVersion)
      catalogLoading.value = false;
  }
}
async function select(role: Role) {
  const request = ++detailVersion;
  selected.value = undefined;
  detailLoading.value = true;
  detailTab.value = 'basic';
  grantOpen.value = false;
  editor.value = false;
  editTarget.value = undefined;
  bindings.clear();
  clearCandidates();
  error.value = '';
  try {
    const result = await rolesApi.get(role.id);
    if (!access.isAlive() || request !== detailVersion) return;
    selected.value = result;
    await bindings.load();
    void enrichBindingLabels();
  } catch (e) {
    if (access.isAlive() && request === detailVersion) failure(e);
  } finally {
    if (access.isAlive() && request === detailVersion)
      detailLoading.value = false;
  }
}
function rememberSubjectLabels(entries: { id: string; label: string }[]) {
  if (!entries.length) return;
  const next = { ...subjectLabels.value };
  for (const entry of entries) {
    if (entry.id && entry.label) next[entry.id] = entry.label;
  }
  subjectLabels.value = next;
}
function subjectDisplay(id: string | undefined) {
  if (!id) return '';
  return subjectLabels.value[id] || '';
}
function editorIsDirty() {
  const original = editTarget.value;
  if (!original) {
    return !!(
      key.value ||
      nameEn.value ||
      nameZh.value ||
      descriptionEn.value ||
      descriptionZh.value ||
      editPermissions.value.length
    );
  }
  const originalZh = original.name.zh || original.name['zh-CN'] || '';
  const originalDescZh =
    original.description?.zh || original.description?.['zh-CN'] || '';
  return (
    nameEn.value !== (original.name.en || '') ||
    nameZh.value !== originalZh ||
    descriptionEn.value !== (original.description?.en || '') ||
    descriptionZh.value !== originalDescZh ||
    editPermissions.value.join('\0') !== (original.permissions || []).join('\0')
  );
}
function resetEditor() {
  editor.value = false;
  editorStep.value = 1;
  editTarget.value = undefined;
  key.value = '';
  nameEn.value = '';
  nameZh.value = '';
  descriptionEn.value = '';
  descriptionZh.value = '';
  editPermissions.value = [];
  error.value = '';
}
function closeEditor() {
  if (locked.value || discardPending.value) return;
  if (!editorIsDirty()) {
    resetEditor();
    return;
  }
  discardPending.value = true;
}
function confirmDiscard() {
  discardPending.value = false;
  resetEditor();
}
function cancelDiscard() {
  discardPending.value = false;
}
function validateBasics() {
  const roleKey = editTarget.value?.key || key.value;
  if (!/^[a-z][a-z0-9_]{1,62}$/.test(roleKey) || !nameEn.value.trim()) {
    error.value = t('invalidRole');
    return false;
  }
  error.value = '';
  return true;
}
function goNextStep() {
  if (locked.value || !validateBasics()) return;
  editorStep.value = 2;
}
function openEditor(role?: Role) {
  if (disabled.value || !canWrite.value || !catalogReady.value || role?.builtin)
    return;
  editTarget.value = role;
  editorStep.value = 1;
  key.value = role?.key || '';
  nameEn.value = role?.name.en || '';
  nameZh.value = role?.name.zh || role?.name['zh-CN'] || '';
  descriptionEn.value = role?.description?.en || '';
  descriptionZh.value =
    role?.description?.zh || role?.description?.['zh-CN'] || '';
  editPermissions.value = [...(role?.permissions || [])];
  error.value = '';
  editor.value = true;
}
function sensitive(keys: string[]) {
  return (
    [
      ...catalog.value
        .filter((item) => item.sensitive && keys.includes(item.key))
        .map((item) => item.key),
      ...keys
        .filter((key) => !catalog.value.some((item) => item.key === key))
        .map((key) => `${key} (${t('unknownPermissionMetadata')})`),
    ].join(', ') || t('noneSelected')
  );
}
async function afterWrite(roleId?: string) {
  const request = ++listVersion;
  clearDetail();
  roles.value = [];
  loading.value = true;
  try {
    if (
      !(await access.authorize()) ||
      !access.isAlive() ||
      request !== listVersion
    )
      return false;
    const result = await rolesApi.list();
    if (!access.isAlive() || request !== listVersion) return false;
    roles.value = result.items;
    const role = roles.value.find((item) => item.id === roleId);
    if (roleId && !role)
      throw new ApiError({
        status: 404,
        code: 'common.not_found',
        title: t('failed'),
      });
    if (role) await select(role);
    return !error.value && !bindingError.value;
  } catch (e) {
    if (access.isAlive() && request === listVersion) failure(e);
    return false;
  } finally {
    if (access.isAlive() && request === listVersion) loading.value = false;
  }
}
async function finishWrite(message: string, roleId?: string) {
  if (!access.isAlive()) return;
  if (await afterWrite(roleId)) notice.value = message;
  else if (access.isAlive()) {
    notice.value = '';
    error.value = `${t('rolesReadbackFailed')} ${error.value}`;
  }
}
function save() {
  if (
    disabled.value ||
    !catalogReady.value ||
    !canWrite.value ||
    editorStep.value !== 2
  )
    return;
  if (!validateBasics()) {
    editorStep.value = 1;
    return;
  }
  const original = editTarget.value;
  const body: RoleInput = {
    key: original?.key || key.value,
    name: { en: nameEn.value.trim(), zh: nameZh.value.trim() },
    description: { en: descriptionEn.value, zh: descriptionZh.value },
    permissions: [...editPermissions.value],
  };
  access.ask(
    t('roleConfirm', {
      name: body.name.zh || body.name.en,
      permissions: body.permissions.join(', ') || t('noneSelected'),
      sensitive: sensitive(body.permissions),
    }),
    async () => {
      if (original) {
        const current = await rolesApi.get(original.id);
        if (!access.isAlive()) return;
        if (current.builtin)
          throw new ApiError({
            status: 409,
            code: 'org.role_builtin',
            title: t('roleBuiltin'),
          });
      }
      const result = original
        ? await rolesApi.update(original.id, body)
        : await rolesApi.create(body);
      const ok = await afterWrite(result.id);
      if (!access.isAlive()) return;
      if (ok) {
        notice.value = t('roleSaved');
        resetEditor();
      } else {
        notice.value = '';
        error.value = `${t('rolesReadbackFailed')} ${error.value}`;
      }
    },
  );
}
function deleteRole() {
  const role = selected.value;
  if (!role || role.builtin || disabled.value || !canWrite.value) return;
  access.ask(t('roleDeleteConfirm', { name: text(role.name) }), async () => {
    const current = await rolesApi.get(role.id);
    if (!access.isAlive()) return;
    if (current.builtin)
      throw new ApiError({
        status: 409,
        code: 'org.role_builtin',
        title: t('roleBuiltin'),
      });
    await rolesApi.delete(role.id);
    await finishWrite(t('roleDeleted'));
  });
}
async function loadSubjects() {
  if (
    disabled.value ||
    candidateLoading.value ||
    !canGrant.value ||
    !candidateRead.value
  )
    return;
  error.value = '';
  subjectId.value = '';
  candidates.clear();
  await candidates.load();
}
function grant() {
  const role = selected.value;
  const candidate = candidateItems.value.find(
    (item) => item.id === subjectId.value,
  );
  const type = subjectType.value;
  if (
    !role ||
    !candidate ||
    disabled.value ||
    !catalogReady.value ||
    !canGrant.value ||
    !candidateRead.value ||
    candidateLoading.value ||
    candidateError.value
  )
    return;
  access.ask(
    t('grantConfirm', {
      role: text(role.name),
      subject: candidate.label,
      sensitive: sensitive(role.permissions),
    }),
    async () => {
      if (
        !hasPermission(
          permissions.value,
          type === 'member' ? 'org.members.read' : 'org.groups.read',
        )
      )
        throw forbidden();
      const current = await rolesApi.get(role.id);
      if (!access.isAlive()) return;
      if (
        JSON.stringify([...current.permissions].sort()) !==
        JSON.stringify([...role.permissions].sort())
      )
        throw new ApiError({
          status: 409,
          code: 'common.conflict',
          title: t('conflict'),
        });
      if (type === 'member') {
        const member = await adminApi.member(candidate.id);
        if (member.status !== 'active')
          throw new ApiError({
            status: 409,
            code: 'org.conflict',
            title: t('activeMemberRequired'),
          });
      } else await orgAdminApi.group(candidate.id);
      if (!access.isAlive()) return;
      await rolesApi.grant({
        roleId: role.id,
        subject: { type, id: candidate.id },
      });
      await finishWrite(t('bindingSaved'), role.id);
    },
    'org.roles.grant',
  );
}
function revoke(binding: RoleBinding) {
  const role = selected.value;
  if (
    !role ||
    disabled.value ||
    !canGrant.value ||
    binding.subject.type === 'service_account' ||
    binding.roleId !== role.id
  )
    return;
  access.ask(
    t('revokeConfirm', {
      role: text(role.name),
      subject: `${binding.subject.type}: ${binding.subject.id}`,
    }),
    async () => {
      await rolesApi.revoke(binding.id);
      await finishWrite(t('bindingRevoked'), role.id);
    },
    'org.roles.grant',
  );
}
function subjectLabel(type: BindingSubject['type']) {
  return t(
    type === 'member'
      ? 'memberSubject'
      : type === 'group'
        ? 'groupSubject'
        : 'serviceSubject',
  );
}
async function enrichBindingLabels() {
  const ids = bindingItems.value.flatMap((item) => [
    item.subject.id,
    item.grantedBy,
  ]);
  const missing = ids.filter(
    (id): id is string => !!id && !subjectLabels.value[id],
  );
  if (!missing.length) return;
  try {
    if (hasPermission(permissions.value, 'org.groups.read')) {
      const groups = await orgAdminApi.groups();
      if (!access.isAlive()) return;
      rememberSubjectLabels(
        groups.items.map((group) => ({ id: group.id, label: group.name })),
      );
    }
    if (hasPermission(permissions.value, 'org.members.read')) {
      const members = await orgApi.listMembers({
        status: 'active',
        limit: 100,
      });
      if (!access.isAlive()) return;
      rememberSubjectLabels(
        members.items.map((member) => ({
          id: member.id,
          label: member.displayName,
        })),
      );
    }
  } catch {
    /* Labels are optional display only; keep compact IDs on failure. */
  }
}
const catalogGroups = computed(() =>
  groupPermissions(catalog.value, catalogQuery.value),
);
const catalogDomains = computed(() =>
  catalogGroups.value.map((group) => group.domain),
);
const filteredCatalogItems = computed(() => {
  const groups = catalogGroups.value;
  if (!catalogDomain.value) return groups.flatMap((group) => group.items);
  return (
    groups.find((group) => group.domain === catalogDomain.value)?.items || []
  );
});
async function changeBindingPageSize(size: number) {
  if (size === bindingPageSize.value) return;
  bindingPageSize.value = size;
  if (subjectType.value === 'member') clearCandidates();
  bindings.clear();
  await bindings.load();
}
function permissionDescription(item: Permission) {
  return localizedPermissionText(item.description, locale.value);
}
async function retryBindings() {
  if (disabled.value || bindingLoading.value) return;
  error.value = '';
  await bindings.refresh();
  void enrichBindingLabels();
}
async function confirm() {
  if (discardPending.value) {
    confirmDiscard();
    return;
  }
  const bindingWrite = pending.value?.permission === 'org.roles.grant';
  const roleId = selected.value?.id;
  await access.confirm();
  if (!bindingWrite || !access.isAlive() || !error.value) return;
  const rejection = error.value;
  await afterWrite(roleId);
  if (access.isAlive())
    error.value = error.value
      ? `${rejection}; ${t('rolesReloadFailed', { error: error.value })}`
      : rejection;
}
</script>
<template>
  <OrgModuleShell>
    <AdminTableToolbar>
      <template #filters>
        <div class="org-segmented" role="tablist">
          <button
            type="button"
            :aria-pressed="viewMode === 'roles'"
            @click="viewMode = 'roles'"
          >
            {{ t('roleManage') }}
          </button>
          <button
            type="button"
            :aria-pressed="viewMode === 'catalog'"
            @click="viewMode = 'catalog'"
          >
            {{ t('roleCatalog') }}
          </button>
        </div>
        <ElInput
          v-if="viewMode === 'catalog'"
          v-model="catalogQuery"
          clearable
          :placeholder="t('permissionSearch')"
          :aria-label="t('permissionSearch')"
          style="max-width: 280px"
        />
      </template>
      <template #actions>
        <OrgAuditLink :permissions="permissions" kind="grant" />
        <OrgAuditLink :permissions="permissions" kind="revoke" />
        <ElButton
          v-if="viewMode === 'roles'"
          :disabled="disabled"
          @click="refresh"
        >
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
        <ElButton
          v-if="viewMode === 'roles' && canWrite"
          type="primary"
          :disabled="disabled || !catalogReady"
          @click="openEditor()"
          >{{ t('createRole') }}</ElButton
        >
        <ElButton
          v-if="viewMode === 'catalog'"
          :disabled="disabled || catalogLoading"
          @click="retryCatalog"
        >
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
      </template>
    </AdminTableToolbar>
    <p v-if="loading || detailLoading" role="status">{{ t('loading') }}</p>
    <p v-if="error" role="alert" class="org-error">
      {{ error }}
      <ElButton :disabled="disabled" @click="refresh">{{
        t('retry')
      }}</ElButton>
    </p>
    <p v-if="notice" role="status" class="org-notice">{{ notice }}</p>
    <p v-if="canRead && !canWrite && !canGrant" class="org-muted">
      {{ t('readonly') }}
    </p>
    <p
      v-if="viewMode === 'roles' && catalogError"
      role="alert"
      class="org-error"
    >
      {{ catalogError }}
      <ElButton :disabled="disabled || catalogLoading" @click="retryCatalog">{{
        t('reloadOptions')
      }}</ElButton>
    </p>

    <template v-if="viewMode === 'roles'">
      <ElTable :data="roles" :empty-text="loading || error ? ' ' : t('empty')">
        <ElTableColumn :label="t('name')" min-width="200">
          <template #default="{ row }">
            <AdminEntityCell
              kind="role"
              :name="text(row.name) || row.key"
              :secondary="row.key"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('roleType')" min-width="120">
          <template #default="{ row }">
            <span class="org-attr-tag">{{
              t(row.builtin ? 'roleBuiltin' : 'roleCustom')
            }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn
          prop="bindingCount"
          :label="t('bindingCount')"
          min-width="100"
          class-name="org-col-nowrap"
        />
        <ElTableColumn
          :label="t('details')"
          width="88"
          align="right"
          class-name="org-col-nowrap"
        >
          <template #default="{ row }">
            <button
              type="button"
              class="org-link-btn"
              :disabled="disabled"
              @click="select(row as Role)"
            >
              {{ t('details') }}
            </button>
          </template>
        </ElTableColumn>
      </ElTable>
    </template>

    <template v-else-if="canRead">
      <p v-if="catalogLoading" role="status">{{ t('loading') }}</p>
      <p v-if="catalogError" role="alert" class="org-error">
        {{ catalogError }}
        <ElButton
          :disabled="disabled || catalogLoading"
          @click="retryCatalog"
          >{{ t('reloadOptions') }}</ElButton
        >
      </p>
      <div v-else class="permission-catalog">
        <nav
          class="permission-catalog__nav"
          :aria-label="t('permissionCatalog')"
        >
          <button
            type="button"
            :aria-current="!catalogDomain || undefined"
            @click="catalogDomain = ''"
          >
            {{ t('allPermissionDomains') }}
          </button>
          <button
            v-for="domain in catalogDomains"
            :key="domain"
            type="button"
            :aria-current="catalogDomain === domain || undefined"
            @click="catalogDomain = domain"
          >
            {{ domainLabel(domain, locale) }}
          </button>
        </nav>
        <div class="permission-catalog__main">
          <ElTable :data="filteredCatalogItems" :empty-text="t('catalogEmpty')">
            <ElTableColumn :label="t('description')" min-width="240">
              <template #default="{ row }">
                <div class="permission-catalog__item">
                  <span class="permission-catalog__primary">{{
                    permissionDescription(row as Permission) ||
                    (row as Permission).key
                  }}</span>
                  <span
                    v-if="permissionDescription(row as Permission)"
                    class="permission-catalog__key"
                    >{{ (row as Permission).key }}</span
                  >
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('sensitivePermission')" width="120">
              <template #default="{ row }">
                <span
                  v-if="row.sensitive"
                  class="permission-selector__sensitive"
                  >⚠ {{ t('sensitiveBadge') }}</span
                >
                <span v-else class="org-muted">{{ t('no') }}</span>
              </template>
            </ElTableColumn>
          </ElTable>
        </div>
      </div>
    </template>

    <AdminDetailDrawer
      :open="!!selected && canRead"
      :locked="disabled"
      size="min(720px, 96vw)"
      @close="clearDetail"
    >
      <template #header>
        <div v-if="selected" class="admin-drawer-head">
          <AdminEntityCell
            kind="role"
            :name="text(selected.name) || selected.key"
            :secondary="selected.key"
          />
          <div class="admin-drawer-head__meta">
            <span class="org-attr-tag">{{
              t(selected.builtin ? 'roleBuiltin' : 'roleCustom')
            }}</span>
          </div>
        </div>
      </template>
      <template v-if="selected">
        <p v-if="bindingError" role="alert" class="org-error">
          {{ bindingError }}
          <ElButton
            :disabled="disabled || bindingLoading"
            @click="retryBindings"
            >{{ t('retry') }}</ElButton
          >
        </p>
        <div class="admin-drawer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            :aria-selected="detailTab === 'basic'"
            @click="detailTab = 'basic'"
          >
            {{ t('roleBasicTab') }}
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="detailTab === 'permissions'"
            @click="detailTab = 'permissions'"
          >
            {{ t('rolePermissionsTab') }}
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="detailTab === 'bindings'"
            @click="detailTab = 'bindings'"
          >
            {{ t('roleBindingsTab') }}
          </button>
        </div>

        <section v-show="detailTab === 'basic'" :aria-label="t('roleBasicTab')">
          <dl class="admin-facts">
            <dt>{{ t('id') }}</dt>
            <dd>
              <AdminCopyableId
                :value="selected.id"
                :copy-label="t('copyId')"
                :copied-label="t('copiedId')"
              />
            </dd>
            <dt>{{ t('roleKey') }}</dt>
            <dd>{{ selected.key }}</dd>
            <dt>{{ t('description') }}</dt>
            <dd>{{ text(selected.description) || '—' }}</dd>
            <dt>{{ t('bindingCount') }}</dt>
            <dd>{{ selected.bindingCount }}</dd>
          </dl>
          <p v-if="selected.builtin" class="org-muted">
            {{ t('builtinReadOnly') }}
          </p>
          <div
            v-if="canWrite && !selected.builtin"
            style="display: flex; gap: 8px; margin-top: 16px"
          >
            <ElButton
              :disabled="disabled || !catalogReady"
              @click="openEditor(selected)"
              >{{ t('editRole') }}</ElButton
            >
            <ElButton
              type="danger"
              plain
              :disabled="disabled"
              @click="deleteRole"
              >{{ t('deleteRole') }}</ElButton
            >
          </div>
        </section>

        <section
          v-show="detailTab === 'permissions'"
          :aria-label="t('rolePermissionsTab')"
        >
          <PermissionGroupedList
            :keys="selected.permissions"
            :catalog="catalog"
            :locale="locale"
            :search-label="t('permissionSearch')"
            :count-label="
              (count) => t('permissionCount', { count: String(count) })
            "
            :sensitive-label="t('sensitiveBadge')"
            :empty-label="t('noneSelected')"
            :unknown-meta-label="t('unknownPermissionMetadata')"
          />
        </section>

        <section
          v-show="detailTab === 'bindings'"
          :aria-label="t('roleBindingsTab')"
        >
          <p class="org-muted">{{ t('serviceReadOnly') }}</p>
          <p v-if="!canGrant" class="org-muted">
            {{ t('grantPermissionRequired') }}
          </p>
          <AdminTableToolbar v-if="canGrant">
            <template #actions>
              <ElButton
                v-if="!grantOpen"
                type="primary"
                :disabled="disabled || !catalogReady"
                @click="grantOpen = true"
                >{{ t('openGrant') }}</ElButton
              >
              <ElButton
                v-else
                :disabled="disabled"
                @click="
                  grantOpen = false;
                  clearCandidates();
                "
                >{{ t('closeGrant') }}</ElButton
              >
            </template>
          </AdminTableToolbar>
          <p v-if="bindingLoading" role="status">{{ t('loading') }}</p>
          <p v-if="bindingError" role="alert" class="org-error">
            {{ bindingError }}
            <ElButton
              :disabled="disabled || bindingLoading"
              @click="retryBindings"
              >{{ t('retry') }}</ElButton
            >
          </p>
          <ElTable
            :data="bindingItems"
            :empty-text="bindingLoading || bindingError ? ' ' : t('empty')"
          >
            <ElTableColumn :label="t('subjectType')" width="100">
              <template #default="{ row }">{{
                subjectLabel(row.subject.type)
              }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('bindingSubject')" min-width="200">
              <template #default="{ row }">
                <div class="org-binding-subject">
                  <span
                    v-if="subjectDisplay(row.subject.id)"
                    class="org-binding-subject__name"
                    >{{ subjectDisplay(row.subject.id) }}</span
                  >
                  <AdminCopyableId
                    compact
                    :value="row.subject.id"
                    :copy-label="t('copyId')"
                    :copied-label="t('copiedId')"
                  />
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('grantedBy')" min-width="160">
              <template #default="{ row }">
                <div v-if="row.grantedBy" class="org-binding-subject">
                  <span
                    v-if="subjectDisplay(row.grantedBy)"
                    class="org-binding-subject__name"
                    >{{ subjectDisplay(row.grantedBy) }}</span
                  >
                  <AdminCopyableId
                    compact
                    :value="row.grantedBy"
                    :copy-label="t('copyId')"
                    :copied-label="t('copiedId')"
                  />
                </div>
                <span v-else class="org-muted">—</span>
              </template>
            </ElTableColumn>
            <ElTableColumn
              v-if="canGrant"
              :label="t('revokeRole')"
              width="100"
              align="right"
            >
              <template #default="{ row }">
                <ElButton
                  v-if="row.subject.type !== 'service_account'"
                  text
                  type="danger"
                  :disabled="disabled || bindingLoading"
                  @click="revoke(row as RoleBinding)"
                  >{{ t('revokeRole') }}</ElButton
                >
              </template>
            </ElTableColumn>
          </ElTable>
          <AdminPagination
            :loading="disabled || bindingLoading"
            :can-previous="!!bindingHistory.length"
            :can-next="!!bindingNext"
            :total="bindings.total.value"
            :item-count="bindingItems.length"
            :page="bindingHistory.length + 1"
            :page-size="bindingPageSize"
            :page-size-options="[...ORG_PAGE_SIZE_OPTIONS]"
            :max-limit="ORG_PAGE_LIMIT_MAX"
            :summary="t('pageItems', { count: String(bindingItems.length) })"
            :page-size-label="t('pageSize')"
            :page-label="
              t('pageNumber', { page: String(bindingHistory.length + 1) })
            "
            :previous-label="t('previous')"
            :next-label="t('next')"
            @previous="bindings.previous"
            @next="bindings.next"
            @update:page-size="changeBindingPageSize"
          />
          <section
            v-if="canGrant && grantOpen"
            class="details"
            style="margin-top: 16px"
          >
            <p class="org-muted">{{ t('grantPanelHint') }}</p>
            <ElSelect
              v-model="subjectType"
              :aria-label="t('subjectType')"
              :options="subjectTypes"
              :disabled="disabled"
              style="width: 160px; margin-bottom: 8px"
            />
            <p v-if="!candidateRead" class="org-muted">
              {{ t('candidateReadRequired') }}
            </p>
            <template v-else>
              <ElForm
                style="
                  display: flex;
                  gap: 8px;
                  flex-wrap: wrap;
                  margin-bottom: 8px;
                "
                :disabled="disabled || candidateLoading"
                @submit.prevent="loadSubjects"
              >
                <ElInput
                  v-if="subjectType === 'member'"
                  v-model="query"
                  :aria-label="t('subjectSearch')"
                  :placeholder="t('subjectSearch')"
                  style="max-width: 240px"
                />
                <ElButton native-type="submit">{{
                  t('loadSubjects')
                }}</ElButton>
              </ElForm>
              <p v-if="candidateLoading" role="status">{{ t('loading') }}</p>
              <p v-if="candidateError" role="alert" class="org-error">
                {{ candidateError }}
              </p>
              <ElSelect
                v-model="subjectId"
                :aria-label="t('chooseSubject')"
                :placeholder="t('chooseSubject')"
                :no-data-text="t('empty')"
                :options="candidateOptions"
                :disabled="disabled || candidateLoading || !!candidateError"
                style="width: 100%; margin-bottom: 8px"
              />
              <AdminPagination
                v-if="subjectType === 'member'"
                :loading="disabled || candidateLoading"
                :can-previous="!!candidateHistory.length"
                :can-next="!!candidateNext"
                :item-count="candidateItems.length"
                :page="candidateHistory.length + 1"
                :page-size="bindingPageSize"
                :show-page-size="false"
                :total="candidates.total.value"
                :summary="
                  t('pageItems', { count: String(candidateItems.length) })
                "
                :previous-label="t('previous')"
                :next-label="t('next')"
                @previous="
                  subjectId = '';
                  candidates.previous();
                "
                @next="
                  subjectId = '';
                  candidates.next();
                "
              />
              <div style="display: flex; gap: 8px; flex-wrap: wrap">
                <ElButton
                  type="primary"
                  :disabled="
                    disabled ||
                    candidateLoading ||
                    !catalogReady ||
                    !subjectId ||
                    !!candidateError
                  "
                  @click="grant"
                  >{{ t('confirmGrant') }}</ElButton
                >
              </div>
            </template>
          </section>
        </section>
      </template>
    </AdminDetailDrawer>

    <AdminFormDialog
      :open="editor && canWrite"
      :title="t(editTarget ? 'editRole' : 'createRole')"
      :locked="locked"
      stepped
      width="min(720px, 94vw)"
      @close="closeEditor"
    >
      <div class="role-editor-steps" aria-hidden="true">
        <span :data-active="editorStep === 1">{{ t('editorStepBasic') }}</span>
        <span :data-active="editorStep === 2">{{
          t('editorStepPermissions')
        }}</span>
      </div>
      <p class="org-muted">{{ t('localizedRoleHint') }}</p>
      <p v-if="editorStep === 2" class="org-muted">
        {{ t('permissionLimit') }}
      </p>
      <p v-if="error" role="alert" class="org-error">{{ error }}</p>
      <ElForm
        label-position="top"
        :disabled="disabled || !catalogReady"
        @submit.prevent="editorStep === 1 ? goNextStep() : save()"
      >
        <div v-show="editorStep === 1">
          <ElFormItem :label="t('roleKey')">
            <ElInput
              v-model="key"
              :disabled="!!editTarget"
              maxlength="63"
              :aria-label="t('roleKey')"
            />
          </ElFormItem>
          <div class="role-editor-grid" style="margin-top: 18px">
            <ElFormItem :label="t('roleNameEn')">
              <ElInput v-model="nameEn" :aria-label="t('roleNameEn')" />
            </ElFormItem>
            <ElFormItem :label="t('roleNameZh')">
              <ElInput v-model="nameZh" :aria-label="t('roleNameZh')" />
            </ElFormItem>
            <ElFormItem :label="t('roleDescriptionEn')">
              <ElInput
                v-model="descriptionEn"
                :aria-label="t('roleDescriptionEn')"
              />
            </ElFormItem>
            <ElFormItem :label="t('roleDescriptionZh')">
              <ElInput
                v-model="descriptionZh"
                :aria-label="t('roleDescriptionZh')"
              />
            </ElFormItem>
          </div>
        </div>
        <div v-show="editorStep === 2">
          <PermissionSelector
            v-model="editPermissions"
            :catalog="catalog"
            :held-permissions="permissions"
            :locale="locale"
            :search-label="t('permissionSearch')"
            :selected-count-label="
              (count) => t('permissionSelectedCount', { count: String(count) })
            "
            :group-selected-label="
              (selected, total) =>
                t('permissionGroupSelected', {
                  selected: String(selected),
                  total: String(total),
                })
            "
            :select-group-label="t('selectGroupPermissions')"
            :clear-group-label="t('clearGroupPermissions')"
            :sensitive-label="t('sensitiveBadge')"
            :ungivable-hint="t('ungivablePermission')"
            :unknown-meta-label="t('unknownPermissionMetadata')"
            :empty-label="t('catalogEmpty')"
          />
        </div>
      </ElForm>
      <template #footer>
        <ElButton native-type="button" :disabled="locked" @click="closeEditor">
          {{ t('cancel') }}
        </ElButton>
        <ElButton
          v-if="editorStep === 2"
          native-type="button"
          :disabled="locked"
          @click="editorStep = 1"
        >
          {{ t('previousStep') }}
        </ElButton>
        <ElButton
          v-if="editorStep === 1"
          native-type="button"
          type="primary"
          :disabled="locked || disabled || !catalogReady"
          @click="goNextStep"
        >
          {{ t('nextStep') }}
        </ElButton>
        <ElButton
          v-if="editorStep === 2"
          native-type="button"
          type="primary"
          :disabled="disabled || !catalogReady || locked"
          @click="save"
        >
          {{ editTarget ? t('saveChanges') : t('createRole') }}
        </ElButton>
      </template>
    </AdminFormDialog>
    <ActionConfirm
      :message="
        pending?.message || (discardPending ? t('discardRoleEdits') : undefined)
      "
      :busy="busy"
      @confirm="confirm"
      @cancel="
        !busy && (discardPending ? cancelDiscard() : (pending = undefined))
      "
    />
  </OrgModuleShell>
</template>
