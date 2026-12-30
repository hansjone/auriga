<script setup lang="ts">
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
  ElSelect,
  ElOption,
  ElInput,
  ElForm,
  ElFormItem,
} from 'element-plus';
import type { Member } from '@auriga/shared';
import { ApiError, isApiError } from '@auriga/shared';
import MemberPicker from '../admin/ui/MemberPicker.vue';
import DepartmentPicker from '../admin/ui/DepartmentPicker.vue';
import { useAdminI18n } from '../admin/messages';
import {
  orgAdminApi,
  ORG_PAGE_LIMIT_MAX,
  ORG_PAGE_SIZE_OPTIONS,
  type Group,
  type GroupDepartment,
  type GroupInput,
} from '../admin/orgApi';
import { useCursorList } from '../admin/useCursorList';
import { useOrgActions, orgError } from '../admin/useOrgActions';
import ActionConfirm from '../admin/ActionConfirm.vue';
import OrgModuleShell from '../admin/ui/OrgModuleShell.vue';
import AdminTableToolbar from '../admin/ui/AdminTableToolbar.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import AdminEntityCell from '../admin/ui/AdminEntityCell.vue';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';
import AdminFormDialog from '../admin/ui/AdminFormDialog.vue';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import AdminEmptyState from '../admin/ui/AdminEmptyState.vue';

const { t } = useAdminI18n();
const access = useOrgActions('org.groups.read', 'org.groups.write', t);
const { busy, error, notice, pending, canRead, canWrite, locked, permissions } =
  access;
/** Groups API returns the full dataset (no cursor). Paginate locally. */
const allGroups = shallowRef<Group[]>([]);
const groupsLoading = ref(false);
const groupsError = ref('');
const groupPage = ref(1);
const groupPageSize = ref(20);
const items = computed(() => {
  const start = (groupPage.value - 1) * groupPageSize.value;
  return allGroups.value.slice(start, start + groupPageSize.value);
});
const groupPageCount = computed(() =>
  Math.max(1, Math.ceil(allGroups.value.length / groupPageSize.value) || 1),
);
const selected = shallowRef<Group>();
const detailLoading = ref(false);
const detailTab = ref<'basic' | 'members'>('basic');
const pickerOpen = ref(false);
const departmentsOpen = ref(false);
let detailVersion = 0;
const editor = ref(false);
const editTarget = shallowRef<Group>();
const name = ref('');
const description = ref('');
const parentId = ref('');
const memberPageSize = ref(20);
const candidates = shallowRef<Member[]>([]);
const pickerReady = ref(false);
const batch = ref<{ id: string; name: string; failure: string }[]>([]);
const processed = ref(0);
const batchSize = ref(0);
const addedIds = computed(() =>
  batch.value.filter((r) => !r.failure).map((r) => r.id),
);
const summary = computed(() =>
  t('batchSummary', {
    success: String(addedIds.value.length),
    failed: String(batch.value.length - addedIds.value.length),
  }),
);
const canPickMembers = computed(() =>
  permissions.value.includes('org.members.read'),
);
const writableGroup = computed(
  () => canWrite.value && selected.value?.source === 'manual',
);
const disabled = computed(
  () => locked.value || groupsLoading.value || detailLoading.value,
);
const members = useCursorList<Member>(
  (cursor) =>
    selected.value
      ? orgAdminApi.groupMembers(
          selected.value.id,
          cursor,
          memberPageSize.value,
        )
      : Promise.resolve({ items: [] }),
  (e) => orgError(e, t),
);
const {
  items: memberItems,
  loading: membersLoading,
  error: membersError,
  history: memberHistory,
  nextCursor: memberNext,
} = members;
const memberPageIndex = computed(() => memberHistory.value.length + 1);

function closePicker() {
  departmentsOpen.value = false;
  pickerOpen.value = false;
  pickerReady.value = false;
  candidates.value = [];
  batch.value = [];
}
function clearDetail() {
  ++detailVersion;
  selected.value = undefined;
  detailLoading.value = false;
  detailTab.value = 'basic';
  closePicker();
  members.clear();
  editor.value = false;
}
onBeforeUnmount(clearDetail);
watch(canRead, (allowed) => {
  if (!allowed) {
    clearDetail();
    allGroups.value = [];
    groupsError.value = '';
  }
});
watch([canPickMembers, writableGroup], ([read, write]) => {
  if (!read || !write) closePicker();
});

async function loadGroups(source: 'read' | 'afterWrite' = 'read') {
  groupsLoading.value = true;
  groupsError.value = '';
  try {
    if (!(await access.authorize(groupsError))) {
      allGroups.value = [];
      return false;
    }
    const result = await orgAdminApi.groups();
    if (!access.isAlive()) return false;
    allGroups.value = result.items;
    if ((groupPage.value - 1) * groupPageSize.value >= allGroups.value.length) {
      groupPage.value = 1;
    }
    return true;
  } catch (e) {
    if (access.isAlive()) {
      // Both membership and the list can fail. Report the reason only once.
      groupsError.value = orgError(e, t);
      const denied = isApiError(e) && (e.status === 401 || e.status === 403);
      if (denied) error.value = '';
      else if (source === 'afterWrite')
        error.value = t('refreshFailedAfterWrite');
      allGroups.value = [];
    }
    return false;
  } finally {
    if (access.isAlive()) groupsLoading.value = false;
  }
}

onMounted(() => void loadGroups());

async function select(group: Group) {
  const version = ++detailVersion;
  selected.value = undefined;
  detailLoading.value = true;
  detailTab.value = 'basic';
  closePicker();
  members.clear();
  editor.value = false;
  error.value = '';
  try {
    const result = await orgAdminApi.group(group.id);
    if (!access.isAlive() || version !== detailVersion) return;
    selected.value = result;
    await members.load();
  } catch (e) {
    if (access.isAlive() && version === detailVersion)
      error.value = orgError(e, t);
  } finally {
    if (access.isAlive() && version === detailVersion)
      detailLoading.value = false;
  }
}
async function refresh() {
  if (locked.value) return;
  const groupId = selected.value?.id;
  clearDetail();
  if (await loadGroups()) {
    error.value = '';
    const group = allGroups.value.find((item) => item.id === groupId);
    if (group) await select(group);
  }
}
function openEditor(group?: Group) {
  if (disabled.value || !canWrite.value || (group && group.source !== 'manual'))
    return;
  editTarget.value = group;
  name.value = group?.name || '';
  description.value = group?.description || '';
  parentId.value = group?.parentId || '';
  error.value = '';
  editor.value = true;
}
function validParent(candidate: Group) {
  if (!editTarget.value) return true;
  const visited = new Set<string>();
  let current: Group | undefined = candidate;
  while (current) {
    if (current.id === editTarget.value.id || visited.has(current.id))
      return false;
    visited.add(current.id);
    current = allGroups.value.find((group) => group.id === current?.parentId);
  }
  return true;
}
const parents = computed(() => allGroups.value.filter(validParent));
function parentLabel(group: Group) {
  return (
    allGroups.value.find((item) => item.id === group.parentId)?.name ||
    group.parentId ||
    t('noParent')
  );
}
async function afterWrite(id?: string) {
  clearDetail();
  if (!(await loadGroups('afterWrite'))) return;
  if (!access.isAlive()) return;
  const group = allGroups.value.find((item) => item.id === id);
  if (group) await select(group);
}
function save() {
  if (
    disabled.value ||
    groupsError.value ||
    !name.value.trim() ||
    name.value.length > 100 ||
    description.value.length > 500
  )
    return;
  const parent = allGroups.value.find((group) => group.id === parentId.value);
  if (parentId.value && (!parent || !validParent(parent))) {
    error.value = t('invalidParent');
    return;
  }
  const target = editTarget.value;
  const body: GroupInput = {
    name: name.value.trim(),
    description: description.value,
    ...(parentId.value !== (target?.parentId || '')
      ? { parentId: parentId.value || null }
      : {}),
  };
  access.ask(t('groupConfirm', { name: body.name }), async () => {
    const result = target
      ? await orgAdminApi.updateGroup(target.id, body)
      : await orgAdminApi.createGroup(body);
    if (!access.isAlive()) return;
    notice.value = t('groupSaved');
    editor.value = false;
    await afterWrite(result.id);
  });
}
function removeGroup() {
  const group = selected.value;
  if (!group || !writableGroup.value || disabled.value) return;
  access.ask(t('deleteGroupConfirm', { name: group.name }), async () => {
    await orgAdminApi.deleteGroup(group.id);
    if (!access.isAlive()) return;
    notice.value = t('groupDeleted');
    await afterWrite();
  });
}
function openPicker() {
  if (!writableGroup.value || !canPickMembers.value || disabled.value) return;
  error.value = '';
  notice.value = '';
  pickerOpen.value = true;
}
function denyPicker(message: string) {
  error.value = message;
  permissions.value = permissions.value.filter((p) => p !== 'org.members.read');
}
function openDepartments() {
  if (!writableGroup.value || !canPickMembers.value || disabled.value) return;
  error.value = '';
  notice.value = '';
  departmentsOpen.value = true;
}
function changeDepartments(departments: GroupDepartment[], linked: boolean) {
  const group = selected.value;
  if (
    !group ||
    !departmentsOpen.value ||
    !canPickMembers.value ||
    !writableGroup.value ||
    disabled.value ||
    !departments.length
  )
    return;
  const names = departments.map((d) => d.name).join('、');
  const prompt = linked
    ? t('linkDepartmentConfirm', { names, group: group.name })
    : t('unlinkDepartmentConfirm', { name: names, group: group.name });
  access.ask(prompt, async () => {
    if (
      !canPickMembers.value ||
      !writableGroup.value ||
      selected.value?.id !== group.id
    ) {
      error.value = t('forbidden');
      return;
    }
    await orgAdminApi.changeDepartments(group.id, {
      departmentIds: departments.map((d) => d.id),
      linked,
    });
    if (!access.isAlive()) return;
    notice.value = t('departmentsSaved');
    await afterWrite(group.id);
    if (selected.value?.id === group.id) detailTab.value = 'members';
  });
}
function addMembers() {
  const group = selected.value;
  if (
    !group ||
    !canPickMembers.value ||
    !writableGroup.value ||
    disabled.value ||
    !pickerReady.value ||
    !candidates.value.length
  )
    return;
  const people = candidates.value;
  const prompt =
    people.length === 1
      ? t('addMemberConfirm', {
          name: people[0].displayName,
          group: group.name,
        })
      : t('batchConfirm', { count: String(people.length), group: group.name });
  access.ask(prompt, async () => {
    batch.value = batch.value.filter((r) => !r.failure);
    processed.value = 0;
    batchSize.value = people.length;
    let saved = 0;
    try {
      for (const [index, member] of people.entries()) {
        // confirm() refreshed access for the first write. Check again between writes.
        if (index && !(await access.authorize())) return;
        if (
          !canPickMembers.value ||
          !writableGroup.value ||
          selected.value?.id !== group.id
        ) {
          throw new ApiError({
            status: 403,
            code: 'common.forbidden',
            title: t('forbidden'),
          });
        }
        let failure = '';
        try {
          await orgAdminApi.addMember(group.id, member.id);
          saved++;
        } catch (e) {
          if (
            isApiError(e) &&
            (e.status === 401 ||
              (e.status === 403 && e.problem.code !== 'org.grant_exceeds_own'))
          )
            throw e;
          failure = orgError(e, t);
        }
        if (!access.isAlive()) return;
        processed.value++;
        batch.value.push({
          id: member.id,
          name: member.displayName + ' (' + (member.email || member.id) + ')',
          failure,
        });
      }
    } catch (e) {
      if (access.isAlive()) {
        closePicker();
        notice.value = t('batchInterrupted', { success: String(saved) });
      }
      throw e;
    }
    if (saved === people.length) {
      notice.value = t('batchComplete', {
        count: String(addedIds.value.length),
      });
      await afterWrite(group.id);
      if (selected.value?.id === group.id) detailTab.value = 'members';
      return;
    }
    candidates.value = people.filter((m) => !addedIds.value.includes(m.id));
    // Keep failed selections available while reconciling the actual group and member count.
    const result = summary.value;
    if (!(await loadGroups('afterWrite'))) {
      if (access.isAlive()) {
        clearDetail();
        notice.value = result;
      }
      return;
    }
    selected.value = allGroups.value.find((g) => g.id === group.id);
    if (!selected.value || !canPickMembers.value || !writableGroup.value) {
      closePicker();
      notice.value = result;
      error.value = t('forbidden');
      return;
    }
    members.clear();
    await members.load();
  });
}
function removeMember(member: Member) {
  const group = selected.value;
  if (!group || !writableGroup.value || disabled.value) return;
  access.ask(
    t('removeMemberConfirm', { name: member.displayName, group: group.name }),
    async () => {
      await orgAdminApi.removeMember(group.id, member.id);
      if (!access.isAlive()) return;
      notice.value = t('membershipSaved');
      await afterWrite(group.id);
      if (selected.value?.id === group.id) detailTab.value = 'members';
    },
  );
}
function changeGroupPageSize(size: number) {
  groupPageSize.value = size;
  groupPage.value = 1;
}
async function changeMemberPageSize(size: number) {
  memberPageSize.value = size;
  members.clear();
  await members.load();
}
</script>

<template>
  <OrgModuleShell>
    <AdminTableToolbar>
      <template #actions>
        <ElButton :disabled="disabled" @click="refresh">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
        <ElButton
          v-if="canWrite"
          type="primary"
          :disabled="disabled || !!groupsError"
          @click="openEditor()"
          >{{ t('createGroup') }}</ElButton
        >
      </template>
    </AdminTableToolbar>
    <p v-if="groupsLoading || detailLoading" role="status">
      {{ t('loading') }}
    </p>
    <p v-if="groupsError" class="org-error" role="alert">
      {{ groupsError }}
      <ElButton :disabled="disabled" @click="refresh">{{
        t('retry')
      }}</ElButton>
    </p>
    <p v-if="error" class="org-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="org-notice" role="status">{{ notice }}</p>
    <p v-if="canRead && !canWrite" class="org-muted">{{ t('readonly') }}</p>
    <ElTable
      :data="items"
      class="org-data-table"
      :empty-text="
        groupsLoading || groupsError || !canRead ? ' ' : t('groupsEmpty')
      "
    >
      <ElTableColumn :label="t('name')" min-width="220">
        <template #default="{ row }">
          <AdminEntityCell
            kind="group"
            :name="row.name"
            :secondary="row.description || undefined"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('parentGroup')" min-width="160">
        <template #default="{ row }">{{ parentLabel(row as Group) }}</template>
      </ElTableColumn>
      <ElTableColumn
        prop="memberCount"
        :label="t('memberCount')"
        width="100"
        class-name="org-col-nowrap"
      />
      <ElTableColumn
        :label="t('source')"
        width="128"
        class-name="org-col-nowrap"
      >
        <template #default="{ row }">
          <span class="org-attr-tag">{{
            row.source === 'manual'
              ? t('manual')
              : row.source === 'mapped'
                ? t('mapped')
                : row.source
          }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('details')" width="88" align="right">
        <template #default="{ row }">
          <button
            type="button"
            class="org-link-btn"
            :disabled="disabled"
            @click="
              notice = '';
              select(row as Group);
            "
          >
            {{ t('details') }}
          </button>
        </template>
      </ElTableColumn>
    </ElTable>
    <AdminPagination
      :loading="disabled"
      :can-previous="groupPage > 1"
      :can-next="groupPage < groupPageCount"
      :total="allGroups.length"
      :item-count="items.length"
      :page="groupPage"
      :page-size="groupPageSize"
      :page-size-options="[...ORG_PAGE_SIZE_OPTIONS]"
      :max-limit="ORG_PAGE_LIMIT_MAX"
      :summary="t('pageItems', { count: String(items.length) })"
      :page-size-label="t('pageSize')"
      :page-label="t('pageNumber', { page: String(groupPage) })"
      :previous-label="t('previous')"
      :next-label="t('next')"
      :hide-when-idle="allGroups.length <= groupPageSize"
      @previous="groupPage = Math.max(1, groupPage - 1)"
      @next="groupPage = Math.min(groupPageCount, groupPage + 1)"
      @update:page-size="changeGroupPageSize"
    />

    <AdminDetailDrawer
      :open="!!selected || detailLoading"
      :locked="disabled"
      size="min(640px, 96vw)"
      @close="clearDetail"
    >
      <template #header>
        <div
          v-if="selected"
          class="admin-drawer-head admin-drawer-head--member"
        >
          <AdminEntityCell kind="group" :name="selected.name" />
          <div class="admin-drawer-head__meta">
            <span>{{ t('memberCount') }} · {{ selected.memberCount }}</span>
            <span class="org-attr-tag">{{
              selected.source === 'manual' ? t('manual') : t('mapped')
            }}</span>
          </div>
        </div>
      </template>
      <section v-if="selected" class="details">
        <h2 class="visually-hidden">{{ selected.name }}</h2>
        <div class="admin-drawer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            :aria-selected="detailTab === 'basic'"
            @click="detailTab = 'basic'"
          >
            {{ t('basicInfo') }}
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="detailTab === 'members'"
            @click="detailTab = 'members'"
          >
            {{ t('groupMembers') }}
          </button>
        </div>

        <section v-show="detailTab === 'basic'" :aria-label="t('basicInfo')">
          <dl class="admin-facts">
            <dt>{{ t('description') }}</dt>
            <dd>{{ selected.description || '—' }}</dd>
            <dt>{{ t('parentGroup') }}</dt>
            <dd>{{ parentLabel(selected) }}</dd>
            <dt>{{ t('memberCount') }}</dt>
            <dd>{{ selected.memberCount }}</dd>
            <dt>{{ t('source') }}</dt>
            <dd>
              {{
                selected.source === 'manual'
                  ? t('manual')
                  : selected.source === 'mapped'
                    ? t('mapped')
                    : selected.source
              }}
            </dd>
            <dt>{{ t('id') }}</dt>
            <dd>
              <AdminCopyableId
                :value="selected.id"
                :copy-label="t('copyId')"
                :copied-label="t('copiedId')"
              />
            </dd>
          </dl>
          <p v-if="selected.source === 'mapped'" class="org-muted">
            {{ t('mappedWarning') }}
          </p>
          <div
            v-if="writableGroup"
            style="display: flex; gap: 8px; margin: 16px 0 0"
          >
            <ElButton
              :disabled="disabled || !!groupsError"
              @click="openEditor(selected)"
              >{{ t('editGroup') }}</ElButton
            >
            <ElButton
              type="danger"
              plain
              :disabled="disabled"
              @click="removeGroup"
              >{{ t('deleteGroup') }}</ElButton
            >
          </div>
        </section>

        <section
          v-show="detailTab === 'members'"
          :aria-label="t('groupMembers')"
        >
          <AdminTableToolbar>
            <template #filters>
              <span class="org-muted"
                >{{ t('memberCount') }} · {{ selected.memberCount }}</span
              >
            </template>
            <template #actions>
              <ElButton
                v-if="writableGroup"
                type="primary"
                :disabled="disabled || !canPickMembers"
                @click="openPicker"
                >{{ t('addMember') }}</ElButton
              >
              <ElButton
                v-if="writableGroup"
                :disabled="disabled || !canPickMembers"
                @click="openDepartments"
              >
                {{ t('addByDepartment') }}
              </ElButton>
            </template>
          </AdminTableToolbar>
          <p v-if="writableGroup && !canPickMembers" class="org-muted">
            {{ t('memberReadRequired') }}
          </p>
          <p v-if="error" class="org-error" role="alert">{{ error }}</p>
          <p v-if="notice" class="org-notice" role="status">{{ notice }}</p>
          <p v-if="membersLoading" role="status">{{ t('loading') }}</p>
          <p v-if="membersError" class="org-error" role="alert">
            {{ membersError }}
            <ElButton
              :disabled="disabled || membersLoading"
              @click="members.refresh"
              >{{ t('retry') }}</ElButton
            >
          </p>
          <AdminEmptyState
            v-if="
              !membersLoading &&
              !membersError &&
              !memberItems.length &&
              !memberHistory.length
            "
            :message="t('groupEmptyMembers')"
          />
          <template v-else>
            <ElTable
              :data="memberItems"
              class="org-data-table"
              :empty-text="
                membersLoading || membersError || !memberHistory.length
                  ? ' '
                  : t('currentPageEmpty')
              "
            >
              <ElTableColumn :label="t('displayName')" min-width="200">
                <template #default="{ row }">
                  <AdminEntityCell
                    kind="member"
                    :name="row.displayName"
                    :secondary="row.email || undefined"
                  />
                </template>
              </ElTableColumn>
              <ElTableColumn
                v-if="writableGroup"
                :label="t('removeMember')"
                width="100"
                align="right"
                class-name="org-col-nowrap"
              >
                <template #default="{ row }">
                  <span v-if="row.viaDepartment" class="org-muted">{{
                    t('viaDepartment')
                  }}</span>
                  <button
                    v-else
                    type="button"
                    class="org-link-btn org-link-btn--danger"
                    :disabled="disabled || membersLoading"
                    @click="removeMember(row as Member)"
                  >
                    {{ t('removeMember') }}
                  </button>
                </template>
              </ElTableColumn>
            </ElTable>
          </template>
          <AdminPagination
            :loading="disabled || membersLoading"
            :can-previous="!!memberHistory.length"
            :can-next="!!memberNext"
            :total="members.total.value"
            :item-count="memberItems.length"
            :page="memberPageIndex"
            :page-size="memberPageSize"
            :page-size-options="[...ORG_PAGE_SIZE_OPTIONS]"
            :max-limit="ORG_PAGE_LIMIT_MAX"
            :summary="t('pageItems', { count: String(memberItems.length) })"
            :page-size-label="t('pageSize')"
            :page-label="t('pageNumber', { page: String(memberPageIndex) })"
            :previous-label="t('previous')"
            :next-label="t('next')"
            :hide-when-idle="
              !memberHistory.length && !memberNext && memberItems.length > 0
            "
            @previous="members.previous"
            @next="members.next"
            @update:page-size="changeMemberPageSize"
          />
        </section>
      </section>
    </AdminDetailDrawer>

    <DepartmentPicker
      v-if="departmentsOpen && selected && writableGroup && canPickMembers"
      :group="selected"
      :locked="locked"
      :error="error"
      @change="changeDepartments"
      @denied="denyPicker"
      @close="closePicker"
    />
    <AdminFormDialog
      :open="pickerOpen && writableGroup && canPickMembers"
      :title="t('pickMemberTitle') + ' · ' + selected?.name"
      width="600px"
      :locked="locked"
      @close="closePicker"
    >
      <p v-if="busy" role="status">
        {{
          t('batchPending', {
            done: String(processed),
            count: String(batchSize),
          })
        }}
      </p>
      <template v-else-if="batch.length">
        <p role="alert">{{ summary }}</p>
        <ul class="batch-results">
          <li
            v-for="result in batch"
            :key="result.id"
            :class="{ 'org-error': result.failure }"
          >
            {{ result.name }} ·
            {{
              result.failure
                ? t('batchFailed') + ' · ' + result.failure
                : t('alreadyJoined')
            }}
          </li>
        </ul>
        <p v-if="membersError" role="alert" class="org-error">
          {{ membersError }}
        </p>
      </template>
      <MemberPicker
        v-model="candidates"
        multiple
        :group-id="selected?.id"
        :added-ids="addedIds"
        :disabled="disabled"
        @ready="pickerReady = $event"
        @denied="denyPicker"
      />
      <template #footer>
        <ElButton :disabled="locked" @click="closePicker">{{
          t('cancel')
        }}</ElButton>
        <ElButton
          type="primary"
          :disabled="
            disabled || !pickerReady || !candidates.length || !canPickMembers
          "
          @click="addMembers"
          >{{ t('confirmAddMember') }}</ElButton
        >
      </template>
    </AdminFormDialog>

    <AdminFormDialog
      :open="editor && canWrite"
      :title="t(editTarget ? 'editGroup' : 'newGroup')"
      width="460px"
      :locked="locked"
      @close="editor = false"
    >
      <p v-if="editTarget?.parentId" class="org-muted">
        {{ t('parentLimit') }}
      </p>
      <p v-if="error" class="org-error" role="alert">{{ error }}</p>
      <ElForm
        :disabled="disabled || !!groupsError"
        label-position="top"
        @submit.prevent="save"
      >
        <ElFormItem :label="t('name')">
          <ElInput v-model="name" maxlength="100" :aria-label="t('name')" />
        </ElFormItem>
        <ElFormItem :label="t('description')">
          <ElInput
            v-model="description"
            maxlength="500"
            type="textarea"
            :aria-label="t('description')"
          />
        </ElFormItem>
        <ElFormItem :label="t('parentGroup')">
          <ElSelect
            v-model="parentId"
            :aria-label="t('parentGroup')"
            :no-data-text="t('empty')"
            :placeholder="t('parentGroup')"
            style="width: 100%"
          >
            <ElOption value="" :label="t('noParent')" />
            <ElOption
              v-for="parent in parents"
              :key="parent.id"
              :value="parent.id"
              :label="parent.name"
            />
          </ElSelect>
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton :disabled="locked" @click="editor = false">{{
          t('cancel')
        }}</ElButton>
        <ElButton
          type="primary"
          :disabled="!name.trim() || disabled || !!groupsError"
          @click="save"
          >{{ editTarget ? t('saveChanges') : t('createGroup') }}</ElButton
        >
      </template>
    </AdminFormDialog>
    <ActionConfirm
      :message="pending?.message"
      :busy="busy"
      @confirm="access.confirm"
      @cancel="!busy && (pending = undefined)"
    />
  </OrgModuleShell>
</template>

<style scoped>
.batch-results {
  flex-shrink: 0;
  margin: 0;
  max-height: 9rem;
  overflow: auto;
  padding-left: 20px;
  overflow-wrap: anywhere;
}
</style>
