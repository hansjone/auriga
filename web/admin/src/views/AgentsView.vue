<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import {
  ApiError,
  type CloudAgent,
  cloudAgentMessages,
  useCloudAgents,
} from '@auriga/shared';
import { apiClient } from '../api';
import { adminApi } from '../admin/api';
import { manageAgentsPermission } from '../admin/navigation';
import RuntimeModuleShell from '../admin/ui/RuntimeModuleShell.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';
import AgentRename from './AgentRename.vue';
import AgentRestart from './AgentRestart.vue';
import AgentAccess from './AgentAccess.vue';
import AgentSharing from './AgentSharing.vue';

const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      ...cloudAgentMessages['zh-CN'],
      entryConnection:
        '无法连接 Agent 入口。请检查网络和入口地址。如使用反向代理，请确认预检和提交请求保留浏览器的 Origin 请求头。',
      name: '名称',
      status: '状态',
      version: '镜像版本',
      network: '查看主进程消息网络',
      focusedMain:
        '已定位该主进程对应的 Agent。就绪后选择“打开管理界面”可重新进入主进程。成员请从门户进入自己的工作区。',
      missingMain:
        '当前列表中没有可确认的主进程。请刷新列表，或请管理员核对部署和消息网络权限。',
      focusRecovery:
        '已定位原 Agent。核对名称，就绪后选择“打开管理界面”。此操作只打开管理端。',
      noRecovery: '没有找到可确认的 Agent。请刷新列表，或请管理员核对部署。',
      allAgents: '查看全部 Agent',
      reconnectTitle: '工作区访问失效或一直显示“重新连接中”？',
      reconnectHelp:
        '如果有未发送的草稿，请先复制到安全位置。为同一个 Agent 选择“打开管理界面”。确认新标签页可以使用后，再关闭旧页。此操作只打开管理端，成员需要从门户重新进入。',
      details: '部署详情',
      deployment: '部署名称',
      instance: '实例 ID',
      rename: '重命名',
      renamed: '显示名称已更新。',
      nameChanged: '实例或名称已变化，请刷新后重新命名。',
      nameUncertain: '未能核实新名称，请刷新列表后核对。',
      restart: '重启实例',
      restarted: '“{name}”已重启。成员可从门户重新进入。',
      restartBusy: '实例正忙，未执行此次重启。请稍后刷新状态。',
      restartVerify: '请重新登录管理台，完成身份验证后再确认重启。',
      restartUncertain:
        '未能确认重启结果。请先刷新列表并打开管理界面核实实例状态，避免重复重启。',
      user: '使用人',
      actions: '操作',
      open: '打开管理界面',
      access: '门户访问',
      unpublished: '未授权',
      all: '团队共享 · 所有用户',
      shared: '团队共享 · {count} 人',
      enable: '已开启多用户。请在门户访问中添加成员。',
      disable: '多用户已关闭，成员数据已保留。',
      resume: '已允许恢复消息网络。',
      empty: '尚未登记 Agent。',
      forbidden: '维护 Agent 需要 {permission} 权限。',
      missing: '找不到所选 Agent，请刷新后重新选择。',
      updated: '门户访问已更新。',
      readback: '变更已提交，请刷新核对最新授权。',
      uncertain: '未能确认变更结果，请刷新核对授权后再操作。',
    },
    en: {
      ...cloudAgentMessages.en,
      entryConnection:
        'Cannot reach the agent entry. Check your network and the entry address. If you use a reverse proxy, verify that it preserves the browser’s Origin header for preflight and POST requests.',
      name: 'Name',
      status: 'Status',
      version: 'Image version',
      network: 'Main process messaging',
      focusedMain:
        'This agent matches the main process. Choose Open admin view when ready to reconnect. Members open their own workspaces from the portal.',
      missingMain:
        'No main process could be confirmed in this list. Refresh or ask an administrator to check the deployment and messaging permissions.',
      focusRecovery:
        'Found the original agent. Check the name and choose Open admin view when ready. This only opens the admin workspace.',
      noRecovery:
        'No matching agent could be confirmed. Refresh or ask an administrator to check the deployment.',
      allAgents: 'Show all agents',
      reconnectTitle: 'Access expired or workspace stuck reconnecting?',
      reconnectHelp:
        'Save any unsent draft somewhere safe first. Choose Open admin view for the same agent. Close the old tab only after the new one works. Members reopen their workspaces from the portal.',
      details: 'Deployment details',
      deployment: 'Deployment name',
      instance: 'Instance ID',
      rename: 'Rename',
      renamed: 'Display name updated.',
      nameChanged: 'The deployment or name changed. Refresh before renaming.',
      nameUncertain:
        'Could not verify the new name. Refresh to check the list.',
      restart: 'Restart instance',
      restarted: '“{name}” restarted. Members can reopen it from the portal.',
      restartBusy:
        'The instance is busy. This request did not restart it. Refresh shortly.',
      restartVerify:
        'Sign in to the console again to verify your identity before confirming the restart.',
      restartUncertain:
        'Could not confirm the restart. Refresh the list and check the admin view before restarting again.',
      user: 'Assigned to',
      actions: 'Actions',
      open: 'Open admin view',
      access: 'Portal access',
      unpublished: 'Unassigned',
      all: 'Team access · All users',
      shared: 'Team access · {count}',
      enable: 'Team access enabled. Add members under Portal access.',
      disable: 'Team access disabled. Member data retained.',
      resume: 'Messaging can now reconnect.',
      empty: 'No agents registered yet.',
      forbidden: 'Managing agents requires {permission}.',
      missing: 'The selected agent was not found. Refresh and select again.',
      updated: 'Portal access updated.',
      readback: 'Change submitted. Refresh to check the latest access.',
      uncertain:
        'Could not confirm the change. Refresh and check access before trying again.',
    },
  },
});
const route = useRoute();
const router = useRouter();
const canReadNetwork = ref(false);
const canReadMembers = ref(false);
const names = ref<Record<string, string>>({});
const notice = ref<{ instanceId: string; key: string; name?: string }>();
const editing = shallowRef<CloudAgent>();
const restarting = shallowRef<CloudAgent>();
async function authorize() {
  const { permissions } = await adminApi.membership();
  if (!permissions.includes(manageAgentsPermission))
    throw new ApiError({
      status: 403,
      code: 'common.forbidden',
      title: 'Forbidden',
    });
  canReadNetwork.value = permissions.includes('iam.network.manage');
  canReadMembers.value = permissions.includes('org.members.read');
  return true;
}
const {
  items,
  loading,
  error,
  refresh,
  open,
  opening,
  cancelOpen,
  failures,
  clear,
} = useCloudAgents(apiClient, 'admin', authorize);
const fromNetwork = computed(() => route.query.mainDevice !== undefined);
const fromRecovery = computed(() => route.query.recoverAgent !== undefined);
const focused = computed(() => fromNetwork.value || fromRecovery.value);
const visibleAgents = computed(() => {
  if (!focused.value) return items.value;
  if (fromNetwork.value && (fromRecovery.value || !canReadNetwork.value))
    return [];
  const id = fromNetwork.value
    ? route.query.mainDevice
    : route.query.recoverAgent;
  if (typeof id !== 'string' || !id) return [];
  const matches = items.value.filter((agent) =>
    fromNetwork.value ? agent.networkDeviceId === id : agent.instanceId === id,
  );
  return matches.length === 1 ? matches : [];
});
const focusHint = computed(() => {
  if (fromNetwork.value)
    return visibleAgents.value.length ? 'focusedMain' : 'missingMain';
  return visibleAgents.value.length ? 'focusRecovery' : 'noRecovery';
});
watch(visibleAgents, (agents) => {
  if (editing.value && !agents.includes(editing.value))
    editing.value = undefined;
  if (restarting.value && !agents.includes(restarting.value))
    restarting.value = undefined;
});
const selected = computed(() =>
  focused.value
    ? undefined
    : items.value.find((agent) => agent.instanceId === route.query.instanceId),
);
watch(selected, (agent) => {
  if (agent) restarting.value = undefined;
});

const visibleNotice = computed(() => {
  const result = notice.value;
  if (!result) return '';
  if (selected.value && selected.value.instanceId !== result.instanceId)
    return '';
  if (
    focused.value &&
    !visibleAgents.value.some((agent) => agent.instanceId === result.instanceId)
  )
    return '';
  return result.key;
});
watch(items, async (agents, _, onCleanup) => {
  editing.value = undefined;
  names.value = {};
  if (!canReadMembers.value) return;
  let current = true;
  onCleanup(() => {
    current = false;
  });
  const ids = Array.from(
    new Set(
      agents.flatMap((agent) => (agent.memberId ? [agent.memberId] : [])),
    ),
  );
  for (let start = 0; current && start < ids.length; start += 4) {
    await Promise.all(
      ids.slice(start, start + 4).map(async (id) => {
        try {
          const member = await adminApi.member(id);
          if (current && member.id === id) names.value[id] = member.displayName;
        } catch {
          // A failed directory lookup never hides or changes the assigned ID.
        }
      }),
    );
  }
});

function select(instanceId?: string) {
  return router.replace({
    path: '/runtime/agents',
    query: instanceId ? { instanceId } : {},
  });
}
function reload() {
  notice.value = undefined;
  return refresh();
}
async function saved(
  instanceId: string,
  accessVersion: string,
  action?: 'enable' | 'disable' | 'resume',
) {
  const keepOpen =
    action === 'enable' || (!action && selected.value?.mode === 'shared');
  clear();
  await select(keepOpen ? instanceId : undefined);
  await refresh();
  notice.value = {
    instanceId,
    key: items.value.some(
      (agent) =>
        agent.instanceId === instanceId &&
        agent.accessVersion === accessVersion,
    )
      ? (action ?? 'updated')
      : 'readback',
  };
}
async function renamed(instanceId: string, name: string) {
  editing.value = undefined;
  await reload();
  if (error.value || loading.value) return;
  notice.value = {
    instanceId,
    key: items.value.some(
      (agent) => agent.instanceId === instanceId && agent.name === name,
    )
      ? 'renamed'
      : 'nameUncertain',
  };
}
async function restarted(agent: CloudAgent) {
  restarting.value = undefined;
  notice.value = {
    instanceId: agent.instanceId,
    key: 'restarted',
    name: agent.name,
  };
  await refresh();
}
function invalidated(
  reason:
    | 'forbidden'
    | 'changed'
    | 'uncertain'
    | 'nameChanged'
    | 'nameUncertain'
    | 'expired'
    | 'restartVerify'
    | 'restartBusy'
    | 'restartUncertain',
) {
  clear();
  notice.value = undefined;
  error.value = reason;
  void select();
}
onMounted(reload);
</script>

<template>
  <RuntimeModuleShell>
    <div class="agent-toolbar">
      <p v-if="visibleNotice" role="status">
        {{ t(visibleNotice, { name: notice?.name }) }}
      </p>
      <ElButton data-refresh-agents :disabled="loading" @click="reload"
        ><AdminRefreshIcon />{{ t(error ? 'retry' : 'refresh') }}</ElButton
      >
    </div>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <p v-else-if="error" role="alert">
      {{ t(error, { permission: manageAgentsPermission }) }}
    </p>
    <template v-else>
      <p v-if="focused" class="main-filter" role="status">
        {{ t(focusHint) }}
        <RouterLink to="/runtime/agents">{{ t('allAgents') }}</RouterLink>
      </p>
      <details v-else-if="items.length" class="reconnect-help">
        <summary>{{ t('reconnectTitle') }}</summary>
        <p>{{ t('reconnectHelp') }}</p>
      </details>
      <p
        v-if="!focused && route.query.instanceId !== undefined && !selected"
        role="alert"
      >
        {{ t('missing') }}
      </p>
      <p v-if="!focused && !items.length" role="status">{{ t('empty') }}</p>
      <table v-if="visibleAgents.length" class="agents">
        <thead>
          <tr>
            <th scope="col">{{ t('name') }}</th>
            <th scope="col">{{ t('status') }}</th>
            <th scope="col">{{ t('user') }}</th>
            <th scope="col">{{ t('actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="agent in visibleAgents" :key="agent.instanceId">
            <th scope="row">
              <div class="agent-heading">
                <span>{{ agent.name }}</span>
                <ElButton
                  v-if="agent.nameVersion"
                  link
                  type="primary"
                  data-rename-agent
                  @click="editing = agent"
                  >{{ t('rename') }}</ElButton
                >
              </div>
              <details>
                <summary>{{ t('details') }}</summary>
                <dl>
                  <template v-if="agent.deploymentName">
                    <dt>{{ t('deployment') }}</dt>
                    <dd>{{ agent.deploymentName }}</dd>
                  </template>
                  <dt>{{ t('instance') }}</dt>
                  <dd>
                    <code>{{ agent.instanceId }}</code>
                  </dd>
                  <dt>{{ t('version') }}</dt>
                  <dd>
                    <code>{{ agent.imageId || '—' }}</code>
                  </dd>
                </dl>
                <RouterLink
                  v-if="canReadNetwork && agent.networkDeviceId"
                  :to="{
                    path: '/runtime/devices',
                    query: { mainDevice: agent.networkDeviceId },
                  }"
                  >{{ t('network') }}</RouterLink
                >
              </details>
            </th>
            <td>
              <AdminStatus
                :tone="agent.status === 'ready' ? 'ok' : 'neutral'"
                :label="t(agent.status)"
              />
            </td>
            <td :data-label="t('user')">
              <span v-if="agent.mode === 'shared'">{{
                agent.allUsers
                  ? t('all')
                  : t('shared', { count: agent.sharedMemberIds?.length ?? 0 })
              }}</span>
              <span v-else-if="agent.memberId" :title="agent.memberId">{{
                names[agent.memberId] || agent.memberId
              }}</span>
              <span v-else class="org-muted">{{ t('unpublished') }}</span>
            </td>
            <td>
              <div class="agent-buttons">
                <ElButton
                  data-restart-agent
                  :disabled="
                    agent.status !== 'ready' ||
                    opening.has(agent.instanceId) ||
                    !!restarting
                  "
                  @click="restarting = agent"
                  >{{ t('restart') }}</ElButton
                >
                <ElButton data-agent-access @click="select(agent.instanceId)">{{
                  t('access')
                }}</ElButton>
                <ElButton
                  data-manage-agent
                  type="primary"
                  :disabled="
                    agent.status !== 'ready' || opening.has(agent.instanceId)
                  "
                  @click="open(agent)"
                  >{{
                    t(opening.has(agent.instanceId) ? 'opening' : 'open')
                  }}</ElButton
                >
              </div>
              <p v-if="failures.has(agent.instanceId)" role="alert">
                {{ t(failures.get(agent.instanceId)!) }}
              </p>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
    <AgentRestart
      v-if="restarting && !selected"
      :agent="restarting"
      @close="restarting = undefined"
      @saved="restarted"
      @invalidated="invalidated"
    />
    <AgentRename
      v-if="editing && !selected"
      :agent="editing"
      @close="editing = undefined"
      @saved="renamed"
      @invalidated="invalidated"
    />
    <AgentSharing
      v-if="selected && route.query.sharing !== undefined"
      :key="route.fullPath"
      :agent="selected"
      :can-read-network="canReadNetwork"
      :action="route.query.sharing"
      :version="route.query.accessVersion"
      @close="select()"
      @saved="saved"
    />
    <AgentAccess
      v-else-if="selected"
      :key="selected.instanceId + ':' + selected.accessVersion"
      :agent="selected"
      :opening="opening.has(selected.instanceId)"
      :open-error="
        failures.has(selected.instanceId)
          ? t(failures.get(selected.instanceId)!)
          : undefined
      "
      :member-name="selected.memberId ? names[selected.memberId] : undefined"
      :can-read-members="canReadMembers"
      @manage="open"
      @cancel-open="cancelOpen"
      @refresh="reload"
      @close="select()"
      @saved="saved"
      @invalidated="invalidated"
    />
  </RuntimeModuleShell>
</template>

<style scoped>
.reconnect-help,
.main-filter {
  margin: 0.5rem 0 1rem;
  font-size: var(--auriga-font-md);
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.reconnect-help summary {
  cursor: pointer;
  color: var(--auriga-text);
}
.reconnect-help p {
  max-width: 48rem;
  margin: 0.4rem 0 0;
  color: var(--auriga-muted);
}
.main-filter a {
  color: inherit;
  text-underline-offset: 3px;
}
.agent-toolbar,
.agent-buttons {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.agent-toolbar {
  margin-bottom: 0.75rem;
}
.agent-toolbar p {
  margin: 0 auto 0 0;
}
.agent-buttons .el-button {
  margin: 0;
}
.agents {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--auriga-font-md);
}
th,
td {
  padding: 0.75rem;
  text-align: left;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--auriga-border);
}
th {
  font-weight: 550;
}
thead th {
  font-size: var(--auriga-font-sm);
  color: var(--auriga-muted);
  background: var(--auriga-field-hover);
}
th:last-child {
  text-align: right;
}
td:last-child {
  width: 1%;
  white-space: nowrap;
}
.agent-buttons {
  flex-wrap: nowrap;
}
td p {
  white-space: normal;
}
.agent-heading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
details {
  font-size: var(--auriga-font-sm);
  font-weight: 400;
  margin-top: 0.35rem;
}
summary,
dt {
  color: var(--auriga-muted);
}
summary {
  width: fit-content;
  cursor: pointer;
}
summary:focus-visible {
  outline: 2px solid var(--auriga-focus);
}
dl {
  margin: 0;
  max-width: 22rem;
}
dt {
  margin-top: 0.55rem;
}
dd {
  margin: 0.2rem 0 0;
  user-select: all;
}
[role='alert'] {
  color: var(--auriga-danger);
}
@media (max-width: 1050px) {
  .agents,
  tbody {
    display: block;
  }
  thead {
    position: absolute;
    clip-path: inset(100%);
    width: 1px;
    height: 1px;
    overflow: hidden;
  }
  tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.65rem;
    padding: 1rem 0;
    border-top: 1px solid var(--auriga-border);
  }
  th,
  td {
    padding: 0;
    border: 0;
  }
  td:nth-child(n + 3) {
    grid-column: 1/-1;
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
  }
  td[data-label]::before {
    content: attr(data-label);
    color: var(--auriga-muted);
  }
  td:last-child {
    width: auto;
  }
  .agent-buttons {
    flex-wrap: wrap;
    justify-content: flex-start;
  }
}
</style>
