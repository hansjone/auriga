<script setup lang="ts">
import OrgAuditLink from '../admin/OrgAuditLink.vue';
import { routeLocationKey, routerKey } from 'vue-router';
import { navigatePage } from '../admin/pageRecovery';
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  ElButton,
  ElTable,
  ElTableColumn,
  ElSelect,
  ElInput,
  ElForm,
  ElFormItem,
  ElDialog,
} from 'element-plus';
import { isApiError } from '@auriga/shared';
import { useAdminI18n } from '../admin/messages';
import {
  orgAdminApi,
  ORG_PAGE_LIMIT_MAX,
  ORG_PAGE_SIZE_OPTIONS,
  type Invitation,
  type InvitationInput,
  type InvitationStatus,
} from '../admin/orgApi';
import { useCursorList } from '../admin/useCursorList';
import { useOrgActions, orgError } from '../admin/useOrgActions';
import ActionConfirm from '../admin/ActionConfirm.vue';
import { rolesApi, type Role } from '../admin/rolesApi';
import { hasPermission } from '../admin/permissions';
import OrgModuleShell from '../admin/ui/OrgModuleShell.vue';
import AdminTableToolbar from '../admin/ui/AdminTableToolbar.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import AdminEntityCell from '../admin/ui/AdminEntityCell.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';
import AdminFormDialog from '../admin/ui/AdminFormDialog.vue';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import AdminDateTime from '../admin/ui/AdminDateTime.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';

const { t, state, locale } = useAdminI18n();
const access = useOrgActions(
  'org.invitations.read',
  'org.invitations.write',
  t,
);
const { busy, error, notice, pending, canRead, canWrite, locked } = access;
const pageSize = ref(20);
const statuses: InvitationStatus[] = ['active', 'used', 'expired', 'revoked'];
const route = inject(routeLocationKey, undefined);
const router = inject(routerKey, undefined);
const localStatus = ref<InvitationStatus | ''>('');
// The overview links directly to active invitations. Read the filter from the
// route so reloading after clearing it cannot silently reapply the old value.
const status = computed<InvitationStatus | ''>({
  get() {
    if (!route || !router) return localStatus.value;
    return statuses.find((value) => value === route.query.status) ?? '';
  },
  set(value) {
    if (!route || !router) {
      localStatus.value = value;
      return;
    }
    if (route.matched.at(-1)?.path !== '/invitations') return;
    const query = { ...route.query };
    if (value) query.status = value;
    else delete query.status;
    void navigatePage(
      router.replace({ path: route.path, query, hash: route.hash }),
    );
  },
});
const statusOptions = computed(() => [
  { value: '', label: t('allStatuses') },
  ...statuses.map((value) => ({
    value,
    label: t('invitationStates.' + value),
  })),
]);
const list = useCursorList<Invitation>(
  async (cursor) => {
    if (!(await access.authorize())) return { items: [] };
    return orgAdminApi.invitations(
      status.value || undefined,
      cursor,
      pageSize.value,
    );
  },
  (e) => {
    const message = orgError(e, t);
    if (isApiError(e) && (e.status === 401 || e.status === 403)) {
      error.value = message;
      access.permissions.value = [];
    }
    return message;
  },
);
const { items, loading, error: listError, nextCursor, history } = list;
const creating = ref(false);
const memberType = ref<InvitationInput['memberType']>('member');
const memberTypes: InvitationInput['memberType'][] = ['member', 'external'];
const roles = ref<Role[]>([]);
const roleIds = ref<string[]>([]);
const rolesLoading = ref(false);
const rolesReady = ref(false);
const rolesError = ref('');
let rolesVersion = 0;
function roleName(role: Role) {
  return (
    (locale.value.startsWith('zh')
      ? role.name.zh || role.name['zh-CN']
      : role.name[locale.value]) ||
    role.name.en ||
    role.key
  );
}
const roleOptions = computed(() =>
  roles.value.map((role) => ({
    value: role.id,
    label: `${roleName(role)} · ${t(role.builtin ? 'roleBuiltin' : 'roleCustom')}`,
    disabled: !role.permissions.every((p) =>
      hasPermission(access.permissions.value, p),
    ),
  })),
);
async function loadRoles() {
  const version = ++rolesVersion;
  rolesLoading.value = true;
  rolesReady.value = false;
  rolesError.value = '';
  roleIds.value = [];
  roles.value = [];
  try {
    if (!(await access.authorize())) return;
    if (!hasPermission(access.permissions.value, 'org.roles.read')) {
      rolesError.value = t('invitationRolesReadRequired');
      return;
    }
    const result = await rolesApi.list();
    if (!access.isAlive() || version !== rolesVersion) return;
    roles.value = result.items;
    const member = roles.value.find((r) => r.key === 'member' && r.builtin);
    if (
      !member ||
      !member.permissions.every((p) =>
        hasPermission(access.permissions.value, p),
      )
    ) {
      rolesError.value = t('defaultMemberRoleUnavailable');
      return;
    }
    roleIds.value = [member.id];
    rolesReady.value = true;
  } catch (e) {
    if (access.isAlive() && version === rolesVersion) {
      rolesError.value = `${t('optionsFailed')} ${orgError(e, t)}`;
      if (isApiError(e) && (e.status === 401 || e.status === 403))
        access.permissions.value = [];
    }
  } finally {
    if (access.isAlive() && version === rolesVersion)
      rolesLoading.value = false;
  }
}
const email = ref('');
const displayName = ref('');
const createdLink = ref<{ url: string; expiresAt: string }>();
const copyNotice = ref('');
let resultVersion = 0;
function clearResult() {
  ++resultVersion;
  createdLink.value = undefined;
  copyNotice.value = '';
}
onBeforeUnmount(clearResult);
watch(canRead, (allowed) => {
  if (!allowed) {
    clearResult();
    list.clear(true);
  }
});
onMounted(() => void list.load());
watch(status, () => {
  if (route && route.matched.at(-1)?.path !== '/invitations') return;
  clearResult();
  creating.value = false;
  list.clear();
  void list.load();
});
async function refresh() {
  if (locked.value) return;
  clearResult();
  creating.value = false;
  await list.refresh();
}
async function retryList() {
  if (locked.value || loading.value) return;
  error.value = '';
  await list.refresh();
}
function newInvitation() {
  clearResult();
  email.value = '';
  displayName.value = '';
  error.value = '';
  creating.value = true;
  memberType.value = 'member';
  void loadRoles();
}
function create() {
  if (loading.value || locked.value || rolesLoading.value || !rolesReady.value)
    return;
  if (
    !memberTypes.includes(memberType.value) ||
    roleIds.value.some(
      (id) => !roleOptions.value.some((o) => o.value === id && !o.disabled),
    )
  ) {
    error.value = t('forbidden');
    return;
  }
  const normalizedEmail = email.value.trim();
  if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    error.value = t('invalidEmail');
    return;
  }
  const body: InvitationInput = {
    memberType: memberType.value,
    maxUses: 1,
    roleIds: [...roleIds.value],
    groupIds: [],
    providerIds: [],
    ...(normalizedEmail ? { email: normalizedEmail } : {}),
    ...(displayName.value.trim()
      ? { displayName: displayName.value.trim() }
      : {}),
  };
  access.ask(
    t('invitationConfirm', {
      email: normalizedEmail || t('anyEmail'),
      type: state(memberType.value),
      roles:
        roles.value
          .filter((r) => roleIds.value.includes(r.id))
          .map(roleName)
          .join(', ') || t('noneSelected'),
    }),
    async () => {
      if (
        !hasPermission(access.permissions.value, 'org.roles.read') ||
        body.roleIds?.some(
          (id) =>
            !roles.value
              .find((r) => r.id === id)
              ?.permissions.every((p) =>
                hasPermission(access.permissions.value, p),
              ),
        )
      ) {
        error.value = t('forbidden');
        return;
      }
      clearResult();
      const request = resultVersion;
      let result: Awaited<ReturnType<typeof orgAdminApi.createInvitation>>;
      try {
        result = await orgAdminApi.createInvitation(body);
      } catch (e) {
        if (!access.isAlive() || request !== resultVersion) return;
        if (isApiError(e) && e.status === 503) {
          error.value = `${t('invitationSourceUnavailable')} ${orgError(e, t)}`;
          return;
        }
        throw e;
      }
      if (!access.isAlive() || request !== resultVersion) return;
      let valid =
        typeof result?.code === 'string' &&
        result.code.length > 0 &&
        typeof result?.url === 'string';
      try {
        const parsed = new URL(result.url);
        valid =
          valid &&
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          !parsed.username &&
          !parsed.password &&
          parsed.origin !== globalThis.location.origin;
      } catch {
        valid = false;
      }
      if (valid) {
        createdLink.value = { url: result.url, expiresAt: result.expiresAt };
        notice.value = t('invitationCreated');
      } else error.value = t('invitationResultInvalid');
      copyNotice.value = '';
      creating.value = false;
      email.value = '';
      displayName.value = '';
      list.clear();
      if (!(await list.load()) && access.isAlive())
        error.value = t('refreshFailedAfterWrite');
    },
  );
}
function revoke(invitation: Invitation) {
  clearResult();
  access.ask(t('invitationRevokeConfirm', { id: invitation.id }), async () => {
    await orgAdminApi.revokeInvitation(invitation.id);
    if (!access.isAlive()) return;
    notice.value = t('invitationRevoked');
    if (!(await list.refresh()) && access.isAlive())
      error.value = t('refreshFailedAfterWrite');
  });
}
async function copyLink() {
  const value = createdLink.value?.url;
  if (!value) return;
  const request = resultVersion;
  try {
    await globalThis.navigator.clipboard.writeText(value);
    if (access.isAlive() && request === resultVersion)
      copyNotice.value = t('invitationCopied');
  } catch {
    if (access.isAlive() && request === resultVersion)
      copyNotice.value = t('invitationCopyFailed');
  }
}
function inviteeName(row: Invitation) {
  return row.displayName || row.email || t('noInviteTarget');
}
function inviteeSecondary(row: Invitation) {
  return row.displayName && row.email ? row.email : undefined;
}
function invitationTone(value: InvitationStatus) {
  if (value === 'active') return 'ok';
  if (value === 'revoked' || value === 'expired') return 'neutral';
  return 'neutral';
}
const pageIndex = computed(() => history.value.length + 1);
async function changePageSize(size: number) {
  if (size === pageSize.value) return;
  pageSize.value = size;
  list.clear();
  await list.load();
}
</script>

<template>
  <OrgModuleShell>
    <AdminTableToolbar>
      <template #filters>
        <ElSelect
          v-model="status"
          :disabled="locked || !!createdLink"
          :aria-label="t('allStatuses')"
          :no-data-text="t('empty')"
          :placeholder="t('allStatuses')"
          style="width: 180px"
          :options="statusOptions"
        />
      </template>
      <template #actions>
        <OrgAuditLink
          :permissions="access.permissions.value"
          kind="invitation"
        />
        <ElButton :disabled="locked || loading" @click="refresh">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
        <ElButton
          v-if="canWrite"
          type="primary"
          :disabled="locked || loading"
          @click="newInvitation"
          >{{ t('newInvitation') }}</ElButton
        >
      </template>
    </AdminTableToolbar>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <p v-if="listError" role="alert" class="org-error">
      {{ listError }}
      <ElButton :disabled="locked || loading" @click="retryList">{{
        t('retry')
      }}</ElButton>
    </p>
    <p v-if="error" role="alert" class="org-error">{{ error }}</p>
    <p v-if="notice" role="status" class="org-notice">{{ notice }}</p>
    <p v-if="canRead && !canWrite" class="org-muted">{{ t('readonly') }}</p>
    <ElTable :data="items" class="org-data-table">
      <template #empty>
        <span
          v-if="!loading && !listError && canRead"
          role="status"
          class="org-empty-results"
        >
          {{
            t(
              pageIndex > 1
                ? 'currentPageEmpty'
                : status
                  ? 'invitationFilterEmpty'
                  : 'invitationsEmpty',
            )
          }}
          <ElButton
            v-if="status"
            link
            type="primary"
            :disabled="locked || !!createdLink"
            data-reset-status
            @click="status = ''"
            >{{ t('resetInvitationStatus') }}</ElButton
          >
        </span>
        <span v-else aria-hidden="true"></span>
      </template>
      <ElTableColumn :label="t('invitee')" min-width="240">
        <template #default="{ row }">
          <div class="org-invitee-cell">
            <AdminEntityCell
              kind="invite"
              :name="inviteeName(row as Invitation)"
              :secondary="inviteeSecondary(row as Invitation)"
            />
            <AdminCopyableId
              class="org-invitee-cell__id"
              compact
              :value="row.id"
              :copy-label="t('copyId')"
              :copied-label="t('copiedId')"
            />
          </div>
        </template>
      </ElTableColumn>
      <ElTableColumn
        :label="t('status')"
        width="110"
        class-name="org-col-nowrap"
      >
        <template #default="{ row }">
          <AdminStatus
            :label="
              statuses.includes(row.status)
                ? t(`invitationStates.${row.status}`)
                : row.status
            "
            :tone="invitationTone(row.status)"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('uses')" width="100" class-name="org-col-nowrap">
        <template #default="{ row }"
          >{{ row.uses }} / {{ row.maxUses }}</template
        >
      </ElTableColumn>
      <ElTableColumn
        :label="t('expires')"
        min-width="160"
        class-name="org-col-nowrap"
      >
        <template #default="{ row }">
          <AdminDateTime :value="row.expiresAt" :locale="locale" />
        </template>
      </ElTableColumn>
      <ElTableColumn
        v-if="canWrite"
        :label="t('revokeInvitation')"
        width="156"
        align="right"
        class-name="org-col-nowrap"
      >
        <template #default="{ row }">
          <button
            type="button"
            class="org-link-btn org-link-btn--danger org-action-nowrap"
            :disabled="locked || loading || row.status !== 'active'"
            @click="revoke(row as Invitation)"
          >
            {{ t('revokeInvitation') }}
          </button>
        </template>
      </ElTableColumn>
    </ElTable>
    <AdminPagination
      :loading="locked || loading"
      :can-previous="!!history.length"
      :can-next="!!nextCursor"
      :total="list.total.value"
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
      @previous="list.previous"
      @next="list.next"
      @update:page-size="changePageSize"
    />

    <AdminFormDialog
      :open="creating && canWrite"
      :title="t('newInvitation')"
      width="500px"
      :locked="locked"
      @close="creating = false"
    >
      <p class="org-muted">{{ t('invitationDefaults') }}</p>
      <ElForm
        :disabled="locked || loading || rolesLoading"
        label-position="top"
        @submit.prevent="create"
      >
        <ElFormItem :label="t('type')">
          <ElSelect
            v-model="memberType"
            :aria-label="t('type')"
            :placeholder="t('type')"
            :options="
              memberTypes.map((value) => ({ value, label: state(value) }))
            "
          />
        </ElFormItem>
        <ElFormItem :label="t('initialRoles')">
          <ElSelect
            v-model="roleIds"
            multiple
            :aria-label="t('initialRoles')"
            :placeholder="t('initialRoles')"
            :options="roleOptions"
            :no-data-text="t('empty')"
            :disabled="!rolesReady"
          />
        </ElFormItem>
        <p v-if="rolesLoading" role="status">{{ t('loading') }}</p>
        <p v-if="rolesError" role="alert" class="org-error">{{ rolesError }}</p>
        <ElButton
          v-if="rolesError"
          :disabled="locked || rolesLoading"
          @click="loadRoles"
          >{{ t('reloadOptions') }}</ElButton
        >
        <ElFormItem :label="`${t('email')}（${t('optional')}）`">
          <ElInput
            v-model="email"
            type="email"
            :aria-label="t('email')"
            :placeholder="t('email')"
          />
        </ElFormItem>
        <ElFormItem :label="`${t('displayName')}（${t('optional')}）`">
          <ElInput
            v-model="displayName"
            :aria-label="t('displayName')"
            :placeholder="t('displayName')"
          />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton :disabled="locked" @click="creating = false">{{
          t('cancel')
        }}</ElButton>
        <ElButton
          type="primary"
          :disabled="!rolesReady || rolesLoading || locked"
          @click="create"
          >{{ t('newInvitation') }}</ElButton
        >
      </template>
    </AdminFormDialog>

    <ActionConfirm
      :message="pending?.message"
      :busy="busy"
      @confirm="access.confirm"
      @cancel="!busy && (pending = undefined)"
    />
    <ElDialog
      :model-value="!!createdLink"
      :title="t('invitationLink')"
      :close-on-click-modal="false"
      width="480px"
      class="admin-dialog"
      @close="clearResult"
    >
      <p class="org-muted">{{ t('invitationLinkWarning') }}</p>
      <template v-if="createdLink">
        <pre class="invitation-link" data-testid="invitation-url">{{
          createdLink.url
        }}</pre>
        <p class="org-muted" data-testid="invitation-expiry">
          {{ t('expires') }}
          <AdminDateTime :value="createdLink.expiresAt" :locale="locale" />
        </p>
      </template>
      <p v-if="loading" role="status">{{ t('loading') }}</p>
      <p v-if="listError" class="org-error" role="alert">
        {{ t('refreshFailedAfterWrite') }} {{ listError }}
      </p>
      <p v-if="copyNotice" role="status">{{ copyNotice }}</p>
      <template #footer>
        <ElButton
          v-if="listError"
          :disabled="locked || loading"
          @click="retryList"
          >{{ t('retry') }}</ElButton
        >
        <ElButton @click="clearResult">{{ t('closeInvitation') }}</ElButton>
        <ElButton v-if="createdLink" type="primary" @click="copyLink">{{
          t('copyInvitationLink')
        }}</ElButton>
      </template>
    </ElDialog>
  </OrgModuleShell>
</template>

<style scoped>
.org-invitee-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.org-invitee-cell__id {
  padding-left: 42px;
}
.invitation-link {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: all;
  padding: 10px 12px;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  background: var(--admin-soft);
  font-size: 12px;
}
</style>
