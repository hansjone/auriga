<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton, ElInput } from 'element-plus';
import {
  isApiError,
  type CloudAgent,
  type Member,
  type WorkspaceComponents,
} from '@auriga/shared';
import { apiClient, orgApi } from '../api';
import { adminApi } from '../admin/api';
import { manageAgentsPermission } from '../admin/navigation';
import { useCursorList } from '../admin/useCursorList';
import ActionConfirm from '../admin/ActionConfirm.vue';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';

const props = defineProps<{
  agent: CloudAgent;
  memberName?: string;
  canReadMembers: boolean;
  opening: boolean;
  openError?: string;
}>();
const emit = defineEmits<{
  close: [];
  manage: [agent: CloudAgent];
  cancelOpen: [instanceId: string];
  refresh: [];
  saved: [instanceId: string, accessVersion: string];
  invalidated: [reason: 'forbidden' | 'changed' | 'uncertain'];
}>();
const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      title: '门户访问',
      current: '当前使用人',
      none: '未授权',
      exclusive: '个人独享',
      all: '所有用户',
      roster: '切回指定成员',
      allConfirm:
        '允许本租户所有当前和今后的有效门户成员访问“{agent}”，包括外部成员。每人使用独立的工作区和会话。原指定名单保留。',
      rosterConfirm:
        '仅保留原名单中的 {count} 人对“{agent}”的访问权限。其他用户会断开连接，个人数据保留。',
      emptyRosterConfirm:
        '“{agent}”的指定名单为空。切回后，所有成员都将失去门户访问权限，现有连接将断开，个人数据保留。多用户仍开启。',
      allHint:
        '当前及今后的所有有效门户成员均可访问。原名单保留了 {count} 人。',
      emptyRosterHint: '当前及今后的所有有效门户成员均可访问。指定名单为空。',
      team: '团队共享 · {count} 人',
      choose: '添加成员',
      noMembers: '还没有成员可以从门户进入。',
      add: '添加所选成员',
      remove: '移除',
      removeLabel: '移除 {member}',
      added: '已授权',
      addConfirm:
        '允许 {member} 从门户进入“{agent}”。该成员使用自己的工作区、会话和个人插件，其他成员的授权保持不变。',
      removeConfirm:
        '移除 {member} 对“{agent}”的访问权限。该成员将断开连接，个人数据保留。其他成员可以继续使用。',
      removeLastConfirm:
        '移除 {member} 对“{agent}”的访问权限。该成员将断开连接，个人数据保留。移除后名单为空，多用户仍开启。',
      shareTitle: '团队共享',
      enableHint:
        '在新标签页的 Auriga 插件中选择“开启多用户”。确认后回到这里刷新授权，再添加成员。',
      revokeFirst: '如需切换到团队共享，请先撤销当前的个人授权。',
      notReady: 'Agent 暂不可用，恢复后请刷新授权。',
      manage: '打开管理界面',
      opening: '正在打开…',
      cancelOpen: '取消打开',
      refreshAccess: '刷新授权',
      searchLabel: '按姓名或邮箱搜索有效账号',
      search: '搜索',
      previous: '上一页',
      next: '下一页',
      loading: '正在查找成员…',
      empty: '未找到有效账号。',
      readFailed: '无法读取成员，请重新搜索。',
      missing: '选择使用人需要 org.members.read 权限。',
      grant: '授权给所选成员',
      revoke: '撤销访问',
      grantConfirm:
        '允许 {member} 从门户进入“{agent}”。独享模式下管理台与门户共用同一个工作区、已安装插件与历史会话，此操作不删除文件。',
      reassignConfirm:
        '将“{agent}”改派给 {member}。原使用人将失去门户访问权限。新使用人将继承该 Agent 的原工作区、已安装插件与历史会话，此操作不删除文件。',
      revokeConfirm:
        '撤销 {member} 对“{agent}”的门户访问权限。保留该 Agent 的工作区、插件与历史会话，不删除文件。',
      invalidMember: '该账号已变更或不可用，请重新搜索并选择有效账号。',
      verify: '需要近期身份验证。请重新登录管理台，刷新授权后再确认操作。',
    },
    en: {
      title: 'Portal access',
      current: 'Current user',
      none: 'Unassigned',
      exclusive: 'Personal access',
      all: 'All users',
      roster: 'Return to selected members',
      allConfirm:
        'Allow all active portal members of this tenant, including external and future members, to use “{agent}”. Each has a separate workspace and sessions. The current roster is retained.',
      rosterConfirm:
        'Only people on the saved list ({count}) will keep portal access to “{agent}”. Others will disconnect and retain their personal data.',
      emptyRosterConfirm:
        'The selected member list for “{agent}” is empty. Everyone will lose portal access and be disconnected. Personal data will be retained. Team access will stay enabled.',
      allHint:
        'All current and future active portal members have access. Returning to selected members will limit access to the saved list ({count}).',
      emptyRosterHint:
        'All current and future active portal members have access. The selected member list is empty.',
      team: 'Team access · {count}',
      choose: 'Add a member',
      noMembers: 'Nobody has portal access yet.',
      add: 'Add selected member',
      remove: 'Remove',
      removeLabel: 'Remove {member}',
      added: 'Already added',
      addConfirm:
        'Give {member} portal access to “{agent}” with their own workspace, conversations and personal plugins. Other members keep their access.',
      removeConfirm:
        'Disconnect {member} from “{agent}” and revoke their access. Their personal data will be retained. Other members can keep working.',
      removeLastConfirm:
        'Disconnect {member} from “{agent}” and revoke their access. Their personal data will be retained. Team access will stay enabled with no members.',
      shareTitle: 'Team access',
      enableHint:
        'In the new tab, enable multiple users in the Auriga plugin. After confirming, return here to refresh access and add members.',
      revokeFirst: 'Revoke personal access before switching to team access.',
      notReady: 'This agent is unavailable. Refresh access when it is ready.',
      manage: 'Open admin view',
      opening: 'Opening…',
      cancelOpen: 'Cancel opening',
      refreshAccess: 'Refresh access',
      searchLabel: 'Search active accounts by name or email',
      search: 'Search',
      previous: 'Previous page',
      next: 'Next page',
      loading: 'Finding members…',
      empty: 'No active accounts found.',
      readFailed: 'Could not load members. Search again.',
      missing: 'Selecting a user requires org.members.read.',
      grant: 'Assign selected member',
      revoke: 'Revoke access',
      grantConfirm:
        'Give {member} portal access to “{agent}”. In exclusive mode, admin and portal share the same workspace, installed plugins, and conversation history. No files will be deleted.',
      reassignConfirm:
        "Reassign “{agent}” to {member} and revoke the previous user's portal access. The new user will inherit the agent's existing workspace, installed plugins, and conversation history. No files will be deleted.",
      revokeConfirm:
        "Revoke portal access to “{agent}” for {member}. The agent's workspace, plugins, and history are retained.",
      invalidMember:
        'This account changed or is unavailable. Search again for an active account.',
      verify:
        'Sign in to the admin console again and refresh access before confirming the action.',
    },
  },
});
const search = ref('');
const selected = ref('');
// A member is an addition or reassignment. An ID removes one shared
// recipient, including a disabled account absent from the active directory.
const pending = shallowRef<Member | string | boolean | null>();
const busy = ref(false);
const error = ref('');
const controller = new globalThis.AbortController();
const { signal } = controller;
const saving = computed(() => busy.value || pending.value !== undefined);
const locked = computed(() => saving.value || props.opening);
const members = useCursorList<Member>(
  async (cursor) => {
    const page = await orgApi.listMembers({
      status: 'active',
      q: search.value.trim() || undefined,
      limit: 20,
      cursor,
    });
    return {
      ...page,
      items: page.items.filter((row) => row.status === 'active'),
    };
  },
  () => 'readFailed',
);
const { items, loading, nextCursor, history, error: readError } = members;
const shared = computed(() => props.agent.mode === 'shared');
const roster = computed(() => props.agent.sharedMemberIds ?? []);
const granted = computed(() => new Set(roster.value));
const names = ref<Record<string, string>>({});
watch(
  () => [props.agent, props.canReadMembers] as const,
  async (_, __, invalidate) => {
    names.value = {};
    if (!props.canReadMembers || !shared.value) return;
    let current = true;
    invalidate(() => {
      current = false;
    });
    const ids = roster.value;
    for (let i = 0; current && i < ids.length; i += 4) {
      await Promise.all(
        ids.slice(i, i + 4).map(async (id) => {
          try {
            const member = await adminApi.member(id);
            if (current && member.id === id)
              names.value[id] = member.displayName;
          } catch {
            // Keep the ID visible and revocable when the directory is unavailable.
          }
        }),
      );
    }
  },
  { immediate: true },
);
const candidate = computed(() =>
  items.value.find(
    (row) =>
      row.id === selected.value &&
      row.id !== props.agent.memberId &&
      !granted.value.has(row.id),
  ),
);
const currentUser = computed(() =>
  props.memberName
    ? props.memberName + ' (' + props.agent.memberId + ')'
    : props.agent.memberId || t('none'),
);
const message = computed(() => {
  const value = pending.value;
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') {
    if (value) return t('allConfirm', { agent: props.agent.name });
    if (!roster.value.length)
      return t('emptyRosterConfirm', { agent: props.agent.name });
    return t('rosterConfirm', {
      agent: props.agent.name,
      count: roster.value.length,
    });
  }
  if (typeof value === 'string')
    return t(
      roster.value.length === 1 ? 'removeLastConfirm' : 'removeConfirm',
      {
        agent: props.agent.name,
        member: names.value[value]
          ? names.value[value] + ' (' + value + ')'
          : value,
      },
    );
  const action = shared.value
    ? 'addConfirm'
    : !value
      ? 'revokeConfirm'
      : props.agent.memberId
        ? 'reassignConfirm'
        : 'grantConfirm';
  return t(action, {
    agent: props.agent.name,
    member: value
      ? value.displayName + ' (' + (value.email || value.id) + ')'
      : currentUser.value,
  });
});

function closeAccess() {
  if (saving.value) return;
  if (props.opening) emit('cancelOpen', props.agent.instanceId);
  emit('close');
}
function manage() {
  const { agent } = props;
  if (locked.value || agent.mode !== 'unpublished' || agent.status !== 'ready')
    return;
  selected.value = '';
  error.value = '';
  emit('manage', agent);
}
function findMembers() {
  if (!props.canReadMembers || busy.value || pending.value !== undefined)
    return;
  members.clear();
  error.value = '';
  void members.load();
}
watch(search, () => members.clear());
watch(items, () => {
  selected.value = '';
});
onMounted(findMembers);
onBeforeUnmount(() => controller.abort());

async function confirm() {
  const member = pending.value;
  if (busy.value || member === undefined) return;
  busy.value = true;
  error.value = '';
  const agent = props.agent;
  pending.value = undefined;
  try {
    const { permissions } = await adminApi.membership();
    if (signal.aborted) return;
    if (!permissions.includes(manageAgentsPermission))
      return emit('invalidated', 'forbidden');
    if (member && typeof member === 'object') {
      if (!permissions.includes('org.members.read'))
        return emit('invalidated', 'changed');
      const latest = await adminApi.member(member.id);
      if (signal.aborted) return;
      if (
        latest.id !== member.id ||
        latest.status !== 'active' ||
        latest.displayName !== member.displayName ||
        latest.email !== member.email
      ) {
        members.clear();
        error.value = 'invalidMember';
        return;
      }
    }
    const changingScope = typeof member === 'boolean';
    const removing = typeof member === 'string';
    if (
      changingScope
        ? !shared.value || !!agent.allUsers === member
        : shared.value
          ? agent.allUsers ||
            member === null ||
            (removing && !granted.value.has(member))
          : removing
    )
      return emit('invalidated', 'changed');
    const memberId = changingScope ? undefined : removing ? member : member?.id;
    const accessVersion = agent.accessVersion;
    const body: WorkspaceComponents['schemas'][
      'CloudAccessChange' | 'CloudMemberChange' | 'CloudSharingChange'] =
      changingScope
        ? { accessVersion, action: member ? 'all' : 'roster' }
        : shared.value && memberId
          ? { accessVersion, memberId, action: removing ? 'remove' : 'add' }
          : { accessVersion, memberId: memberId ?? null };
    const path =
      '/api/workspace/v1/admin/agents/' +
      agent.instanceId +
      (changingScope ? '/sharing' : shared.value ? '/members' : '/access');
    const result = await apiClient.post<
      WorkspaceComponents['schemas']['CloudAccessVersion']
    >(path, body, {
      signal,
      cache: 'no-store',
    });
    if (signal.aborted) return;
    if (
      !result ||
      typeof result.accessVersion !== 'string' ||
      !/^[a-f0-9]{64}$/.test(result.accessVersion)
    )
      return emit('invalidated', 'uncertain');
    emit('saved', agent.instanceId, result.accessVersion);
  } catch (e) {
    if (signal.aborted) return;
    if (
      isApiError(e) &&
      e.status === 403 &&
      e.problem.code === 'iam.step_up_required'
    )
      error.value = 'verify';
    else if (isApiError(e) && (e.status === 401 || e.status === 403))
      emit('invalidated', 'forbidden');
    else if (isApiError(e) && (e.status === 412 || e.status === 404))
      emit('invalidated', 'changed');
    else emit('invalidated', 'uncertain');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AdminDetailDrawer
    open
    :locked="saving"
    :title="t('title')"
    size="min(480px, 100%)"
    @close="closeAccess"
  >
    <section class="assignment">
      <div class="access-heading">
        <h2>{{ agent.name }}</h2>
        <ElButton
          v-if="opening"
          data-cancel-open
          @click="emit('cancelOpen', agent.instanceId)"
          >{{ t('cancelOpen') }}</ElButton
        >
        <ElButton
          data-refresh-access
          :disabled="locked"
          @click="emit('refresh')"
        >
          <AdminRefreshIcon />{{ t('refreshAccess') }}
        </ElButton>
      </div>
      <code>{{ agent.instanceId }}</code>
      <template v-if="shared">
        <h3>
          {{ agent.allUsers ? t('all') : t('team', { count: roster.length }) }}
        </h3>
        <ElButton
          data-agent-scope
          :disabled="locked"
          @click="pending = !agent.allUsers"
          >{{ t(agent.allUsers ? 'roster' : 'all') }}</ElButton
        >
        <p v-if="agent.allUsers">
          {{
            roster.length
              ? t('allHint', { count: roster.length })
              : t('emptyRosterHint')
          }}
        </p>
        <p v-else-if="!roster.length">{{ t('noMembers') }}</p>
        <ul v-else class="roster">
          <li v-for="id in roster" :key="id">
            <span
              >{{ names[id] || id
              }}<small v-if="names[id]">{{ id }}</small></span
            >
            <ElButton
              plain
              type="danger"
              size="small"
              data-remove-member
              :disabled="locked"
              :aria-label="t('removeLabel', { member: names[id] || id })"
              @click="pending = id"
              >{{ t('remove') }}</ElButton
            >
          </li>
        </ul>
      </template>
      <template v-else>
        <p>{{ t('current') }}</p>
        <strong>{{ currentUser }}</strong>
        <section v-if="agent.mode === 'unpublished'" class="share-setup">
          <h3>{{ t('shareTitle') }}</h3>
          <p>{{ t(agent.status === 'ready' ? 'enableHint' : 'notReady') }}</p>
          <ElButton
            data-setup-sharing
            type="primary"
            plain
            :disabled="locked || agent.status !== 'ready'"
            @click="manage"
          >
            {{ t(opening ? 'opening' : 'manage') }}
          </ElButton>
          <p v-if="openError" data-access-open-error role="alert">
            {{ openError }}
          </p>
        </section>
        <p v-else>{{ t('revokeFirst') }}</p>
      </template>
      <p v-if="error" role="alert">{{ t(error) }}</p>
      <template v-if="!agent.allUsers">
        <h3>{{ t(shared ? 'choose' : 'exclusive') }}</h3>
        <p v-if="!canReadMembers">{{ t('missing') }}</p>
        <template v-else>
          <form @submit.prevent="findMembers">
            <ElInput
              v-model="search"
              :disabled="locked"
              :aria-label="t('searchLabel')"
              :placeholder="t('searchLabel')"
              clearable
            />
            <ElButton native-type="submit" :disabled="locked || loading">{{
              t('search')
            }}</ElButton>
          </form>
          <p v-if="loading" role="status">{{ t('loading') }}</p>
          <p v-else-if="readError" role="alert">{{ t(readError) }}</p>
          <p v-else-if="!items.length">{{ t('empty') }}</p>
          <label v-for="member in items" :key="member.id">
            <input
              v-model="selected"
              name="member"
              type="radio"
              data-agent-member
              :value="member.id"
              :disabled="
                locked || member.id === agent.memberId || granted.has(member.id)
              "
            />
            <span
              >{{ member.displayName
              }}<small>{{ member.email || member.id }}</small></span
            >
            <small v-if="granted.has(member.id)" class="already">{{
              t('added')
            }}</small>
          </label>
          <AdminPagination
            :page="history.length + 1"
            :can-previous="!!history.length"
            :can-next="!!nextCursor"
            :show-page-size="false"
            hide-when-idle
            :loading="locked || loading"
            :previous-label="t('previous')"
            :next-label="t('next')"
            @previous="members.previous"
            @next="members.next"
          />
        </template>
      </template>
    </section>
    <template #footer>
      <div class="access-actions">
        <ElButton
          v-if="agent.memberId"
          data-agent-revoke
          type="danger"
          plain
          :disabled="locked"
          @click="pending = null"
          >{{ t('revoke') }}</ElButton
        >
        <ElButton
          v-if="canReadMembers && !agent.allUsers"
          data-agent-grant
          type="primary"
          :disabled="locked || !candidate"
          @click="pending = candidate"
          >{{ t(shared ? 'add' : 'grant') }}</ElButton
        >
      </div>
    </template>
  </AdminDetailDrawer>
  <ActionConfirm
    :message="message"
    :busy="busy"
    @cancel="pending = undefined"
    @confirm="confirm"
  />
</template>

<style scoped>
.access-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
}
.access-actions .el-button {
  margin: 0;
}
.assignment {
  overflow-wrap: anywhere;
}
.access-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.4rem;
}
.share-setup {
  margin-top: 1.5rem;
  padding-bottom: 1.25rem;
  border-bottom: 1px solid var(--auriga-border);
}
.share-setup h3 {
  margin: 0;
}
.share-setup p {
  margin: 0.6rem 0 0.85rem;
  line-height: 1.6;
}
.roster {
  padding: 0;
  margin: 0;
  list-style: none;
}
.roster li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  border-bottom: 1px solid var(--auriga-border);
  padding: 0.65rem 0;
}
.already {
  margin-left: auto;
  white-space: nowrap;
}
h2,
h3 {
  font-size: var(--auriga-font-lg);
  margin: 0;
}
h3 {
  margin: 1.5rem 0 0.75rem;
}
code,
p,
small {
  font-size: var(--auriga-font-sm);
  color: var(--auriga-muted);
}
p {
  margin: 1rem 0 0.25rem;
}
form,
label {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
label {
  padding: 0.65rem 0;
  border-bottom: 1px solid var(--auriga-border);
  cursor: pointer;
}
input {
  accent-color: var(--auriga-accent);
}
small {
  display: block;
}
[role='alert'] {
  color: var(--auriga-danger);
}
</style>
