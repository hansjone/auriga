<script setup lang="ts">
import OrgAuditLink from '../admin/OrgAuditLink.vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElButton, ElInput, ElTable, ElTableColumn } from 'element-plus';
import type { Member } from '@auriga/shared';
import { orgApi } from '../api';
import { adminApi } from '../admin/api';
import { devicesApi, isField, type AdminDevice } from '../admin/devicesApi';
import { useManagement } from '../admin/useManagement';
import { useAdminI18n } from '../admin/messages';
import ActionConfirm from '../admin/ActionConfirm.vue';
import MemberRoles from '../admin/MemberRoles.vue';
import OrgModuleShell from '../admin/ui/OrgModuleShell.vue';
import AdminTableToolbar from '../admin/ui/AdminTableToolbar.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import AdminEntityCell from '../admin/ui/AdminEntityCell.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import AdminDateTime from '../admin/ui/AdminDateTime.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import { hasPermission } from '../admin/permissions';
import { ORG_PAGE_LIMIT_MAX, ORG_PAGE_SIZE_OPTIONS } from '../admin/orgApi';

const { t, state, locale } = useAdminI18n();
const q = ref('');
const pageSize = ref(20);
const roleLocked = ref(false);
const detailTab = ref<'basic' | 'roles'>('basic');
const canInvite = ref(false);
const memberDevices = ref<AdminDevice[]>([]);
const memberDevicesLoading = ref(false);
const memberDevicesError = ref('');
let deviceLoadSeq = 0;
const {
  items,
  selected,
  loading,
  detailLoading,
  busy,
  locked,
  error,
  detailError,
  notice,
  pending,
  canWrite,
  history,
  nextCursor,
  total,
  load,
  select,
  close,
  reset,
  ask,
  confirm,
  next,
  previous,
  permissions,
} = useManagement<Member>({
  read: 'org.members.read',
  write: 'org.members.write',
  list: (cursor) =>
    orgApi.listMembers({
      q: q.value || undefined,
      limit: pageSize.value,
      cursor,
    }),
  detail: (member) => adminApi.member(member.id),
  t,
});
const pageLocked = computed(() => locked.value || roleLocked.value);
const pageIndex = computed(() => history.value.length + 1);
const canReadDevices = computed(() =>
  hasPermission(permissions.value, 'iam.network.manage'),
);
async function loadMemberDevices(accountId: string) {
  const seq = ++deviceLoadSeq;
  memberDevices.value = [];
  memberDevicesError.value = '';
  if (!canReadDevices.value) {
    memberDevicesLoading.value = false;
    return;
  }
  memberDevicesLoading.value = true;
  try {
    const result = await devicesApi.list(accountId, undefined, true);
    if (seq !== deviceLoadSeq) return;
    const rank = (d: AdminDevice) =>
      d.online === 'online' ? 0 : d.online === 'offline' ? 1 : 2;
    memberDevices.value = result.items
      .filter(
        (d) =>
          d.accountId === accountId && isField(d) && d.status !== 'revoked',
      )
      .sort((a, b) => rank(a) - rank(b));
  } catch {
    if (seq !== deviceLoadSeq) return;
    memberDevicesError.value = t('memberTerminalsError');
  } finally {
    if (seq === deviceLoadSeq) memberDevicesLoading.value = false;
  }
}
function deviceOnlineLabel(online: AdminDevice['online']) {
  return t(
    online === 'online'
      ? 'devicesOnlineValue'
      : online === 'offline'
        ? 'devicesOfflineValue'
        : 'devicesStateUnknown',
  );
}
function deviceOnlineTone(
  online: AdminDevice['online'],
): 'ok' | 'warn' | 'bad' | 'neutral' {
  return online === 'online' ? 'ok' : online === 'offline' ? 'bad' : 'neutral';
}
watch(selected, (value) => {
  roleLocked.value = false;
  detailTab.value = 'basic';
  if (!value) {
    deviceLoadSeq++;
    memberDevices.value = [];
    memberDevicesError.value = '';
    memberDevicesLoading.value = false;
    return;
  }
  void loadMemberDevices(value.id);
});
async function rolesUpdated() {
  const refreshed = await load();
  notice.value =
    !refreshed || detailError.value
      ? t('refreshFailedAfterWrite')
      : t('memberRolesSaved');
}
onMounted(async () => {
  await load();
  canInvite.value = hasPermission(permissions.value, 'org.invitations.write');
});
watch(permissions, (value) => {
  canInvite.value = hasPermission(value, 'org.invitations.write');
});
let timer: ReturnType<typeof setTimeout> | undefined;
watch(q, () => {
  if (timer) globalThis.clearTimeout(timer);
  reset();
  timer = setTimeout(() => void load(true), 250);
});
onBeforeUnmount(() => {
  deviceLoadSeq++;
  if (timer) globalThis.clearTimeout(timer);
});
function setStatus(action: 'enable' | 'disable') {
  const member = selected.value;
  if (member)
    ask({
      message: t('memberConfirm', {
        name: member.displayName,
        action: t(action),
      }),
      run: () => adminApi.setMemberStatus(member.id, action),
      success: t('memberSaved'),
    });
}
function statusTone(status: Member['status']) {
  if (status === 'active') return 'ok';
  if (status === 'disabled') return 'neutral';
  return 'neutral';
}
function closeMemberDetail() {
  // A failed load closes the drawer automatically. Its after-leave event
  // must not clear the error now shown above the list.
  if (selected.value) close();
}
function openRow(row: Member) {
  if (!pageLocked.value) void select(row);
}
async function changePageSize(size: number) {
  if (size === pageSize.value) return;
  pageSize.value = size;
  reset();
  await load(true);
}
</script>

<template>
  <OrgModuleShell>
    <AdminTableToolbar>
      <template #filters>
        <ElInput
          v-model="q"
          :disabled="roleLocked || busy || !!pending"
          clearable
          :placeholder="t('search')"
          :aria-label="t('search')"
        >
          <template #prefix>
            <svg
              class="org-input-icon"
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
              fill="none"
            >
              <circle
                cx="7"
                cy="7"
                r="4.5"
                stroke="currentColor"
                stroke-width="1.4"
              />
              <path
                d="m10.5 10.5 3 3"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
              />
            </svg>
          </template>
        </ElInput>
      </template>
      <template #actions>
        <OrgAuditLink :permissions="permissions" kind="member" />
        <ElButton :disabled="pageLocked" @click="load()">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
        <RouterLink
          v-if="canInvite"
          to="/invitations"
          class="el-button el-button--primary"
          >{{ t('inviteMember') }}</RouterLink
        >
      </template>
    </AdminTableToolbar>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <p v-if="error" class="org-error" role="alert">
      {{ error }}
      <ElButton :disabled="pageLocked" @click="load()">{{
        t('retry')
      }}</ElButton>
    </p>
    <p v-if="detailError && !selected" role="alert" class="org-error">
      {{ detailError }}
    </p>
    <p v-if="notice" class="org-notice" role="status">{{ notice }}</p>
    <ElTable
      :data="items"
      :aria-busy="loading"
      class="org-data-table"
      @row-click="(row: Member) => openRow(row)"
    >
      <template #empty>
        <span v-if="!loading && !error" role="status" class="org-empty-results">
          {{
            t(
              pageIndex > 1
                ? 'currentPageEmpty'
                : q
                  ? 'memberSearchEmpty'
                  : 'membersEmpty',
            )
          }}
          <ElButton
            v-if="q"
            link
            type="primary"
            :disabled="pageLocked"
            data-clear-search
            @click="q = ''"
            >{{ t('clearMemberSearch') }}</ElButton
          >
        </span>
        <span v-else aria-hidden="true"></span>
      </template>
      <ElTableColumn :label="t('sectionMembers')" min-width="240">
        <template #default="{ row }">
          <AdminEntityCell
            kind="member"
            :name="row.displayName"
            :secondary="row.email || undefined"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn
        :label="t('type')"
        min-width="120"
        class-name="org-col-nowrap"
      >
        <template #default="{ row }"
          ><span class="org-attr">{{ state(row.memberType) }}</span></template
        >
      </ElTableColumn>
      <ElTableColumn :label="t('roles')" min-width="140">
        <template #default="{ row }">
          <span class="org-col-nowrap" :title="row.roleKeys.join(', ')">{{
            row.roleKeys.join(', ') || '—'
          }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn
        :label="t('status')"
        width="110"
        class-name="org-col-nowrap"
      >
        <template #default="{ row }">
          <AdminStatus
            :label="state(row.status)"
            :tone="statusTone(row.status)"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('details')" width="88" align="right">
        <template #default="{ row }">
          <button
            type="button"
            class="org-link-btn"
            :disabled="pageLocked"
            @click.stop="select(row as Member)"
          >
            {{ t('details') }}
          </button>
        </template>
      </ElTableColumn>
    </ElTable>
    <AdminPagination
      :loading="pageLocked"
      :can-previous="!!history.length"
      :can-next="!!nextCursor"
      :total="total"
      :item-count="items.length"
      :page="pageIndex"
      :page-size="pageSize"
      :page-size-options="[...ORG_PAGE_SIZE_OPTIONS]"
      :max-limit="ORG_PAGE_LIMIT_MAX"
      :summary="t('pageItems', { count: String(items.length) })"
      :page-size-label="t('pageSize')"
      :page-label="t('pageNumber', { page: String(pageIndex) })"
      :previous-label="t('previous')"
      :next-label="t('next')"
      @previous="previous"
      @next="next"
      @update:page-size="changePageSize"
    />

    <AdminDetailDrawer
      :open="!!selected || detailLoading"
      :locked="pageLocked"
      size="min(660px, 96vw)"
      @close="closeMemberDetail"
    >
      <template #header>
        <div
          v-if="selected"
          class="admin-drawer-head admin-drawer-head--member"
        >
          <p class="admin-drawer-head__eyebrow">{{ t('memberDetail') }}</p>
          <div class="admin-drawer-head__identity">
            <AdminEntityCell
              kind="member"
              :name="selected.displayName"
              :secondary="selected.email || undefined"
            />
          </div>
          <div class="admin-drawer-head__meta">
            <span>{{ state(selected.memberType) }}</span>
            <AdminStatus
              :label="state(selected.status)"
              :tone="statusTone(selected.status)"
            />
          </div>
        </div>
        <div v-else class="admin-drawer-head__name">{{ t('details') }}</div>
      </template>

      <p v-if="detailLoading" role="status">{{ t('loading') }}</p>
      <p v-if="selected && detailError" class="org-error" role="alert">
        {{ detailError }}
      </p>
      <template v-if="selected">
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
            :aria-selected="detailTab === 'roles'"
            @click="detailTab = 'roles'"
          >
            {{ t('rolesAuth') }}
          </button>
        </div>

        <section v-show="detailTab === 'basic'" :aria-label="t('basicInfo')">
          <dl class="admin-facts">
            <dt>{{ t('roles') }}</dt>
            <dd>{{ selected.roleKeys.join(', ') || '—' }}</dd>
            <dt>{{ t('groups') }}</dt>
            <dd>{{ selected.groupIds.join(', ') || '—' }}</dd>
            <dt>{{ t('created') }}</dt>
            <dd>
              <AdminDateTime :value="selected.createdAt" :locale="locale" />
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

          <div
            v-if="canReadDevices"
            class="member-terminals"
            data-test="member-terminals"
          >
            <h3 class="member-terminals__title">{{ t('memberTerminals') }}</h3>
            <p v-if="memberDevicesLoading" class="org-muted" role="status">
              {{ t('loading') }}
            </p>
            <p v-else-if="memberDevicesError" class="org-error" role="alert">
              {{ memberDevicesError }}
            </p>
            <p v-else-if="!memberDevices.length" class="org-muted">
              {{ t('memberTerminalsEmpty') }}
            </p>
            <ul v-else class="member-terminals__list">
              <li
                v-for="device in memberDevices"
                :key="device.id"
                class="member-terminals__item"
              >
                <div class="member-terminals__head">
                  <strong class="member-terminals__name">{{
                    device.name
                  }}</strong>
                  <AdminStatus
                    :label="deviceOnlineLabel(device.online)"
                    :tone="deviceOnlineTone(device.online)"
                  />
                </div>
                <div class="member-terminals__meta">
                  <span>
                    {{ t('devicesVersion') }}
                    <code
                      v-if="device.clientVersion?.trim()"
                      class="member-terminals__version"
                      >{{ device.clientVersion.trim() }}</code
                    >
                    <span v-else class="org-muted">{{
                      t('devicesVersionUnreported')
                    }}</span>
                  </span>
                  <span v-if="device.platform" class="org-muted">{{
                    device.platform
                  }}</span>
                  <span v-if="device.lastSeenAt" class="org-muted">
                    <AdminDateTime
                      :value="device.lastSeenAt"
                      :locale="locale"
                    />
                  </span>
                </div>
              </li>
            </ul>
          </div>
        </section>

        <section v-show="detailTab === 'roles'" :aria-label="t('rolesAuth')">
          <MemberRoles
            :key="selected.id"
            :member-id="selected.id"
            :member-name="selected.displayName"
            :member-status="selected.status"
            :disabled="locked"
            @locked="roleLocked = $event"
            @updated="rolesUpdated"
          />
        </section>
      </template>

      <p
        v-if="selected && !canWrite && detailTab === 'basic'"
        class="org-muted"
        style="margin-top: 16px"
      >
        {{ t('readonly') }}
      </p>

      <template v-if="selected && canWrite && detailTab === 'basic'" #footer>
        <strong style="margin-right: auto; font-size: 13px">{{
          t('accountActions')
        }}</strong>
        <ElButton
          v-if="selected.status === 'active'"
          type="danger"
          plain
          :disabled="pageLocked"
          @click="setStatus('disable')"
          >{{ t('disable') }}</ElButton
        >
        <ElButton
          v-if="selected.status === 'disabled'"
          :disabled="pageLocked"
          @click="setStatus('enable')"
          >{{ t('enable') }}</ElButton
        >
      </template>
    </AdminDetailDrawer>
    <ActionConfirm
      :open="!!pending"
      :message="pending?.message ?? ''"
      :busy="busy"
      @cancel="pending = undefined"
      @confirm="confirm"
    />
  </OrgModuleShell>
</template>

<style scoped>
.member-terminals {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--auriga-border);
}
.member-terminals__title {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
}
.member-terminals__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.member-terminals__item {
  padding: 10px 12px;
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
  background: var(--auriga-bg, rgba(127, 127, 127, 0.03));
  display: grid;
  gap: 6px;
}
.member-terminals__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.member-terminals__name {
  font-size: 13px;
  font-weight: 600;
}
.member-terminals__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  font-size: 12.5px;
  align-items: center;
}
.member-terminals__version {
  font-family: var(--auriga-font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--auriga-bg, rgba(127, 127, 127, 0.1));
}
</style>
