<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { ApiError, cloudAgentMessages, useCloudAgents } from '@auriga/shared';
import { apiClient } from '../api';
import { adminApi } from '../admin/api';
import { manageAgentsPermission } from '../admin/navigation';
import RuntimeModuleShell from '../admin/ui/RuntimeModuleShell.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';
import AgentAccess from './AgentAccess.vue';
import AgentSharing from './AgentSharing.vue';

const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      ...cloudAgentMessages['zh-CN'],
      name: '名称',
      status: '状态',
      version: '版本',
      user: '使用人',
      actions: '操作',
      open: '打开管理界面',
      access: '门户访问',
      unpublished: '未授权',
      all: '团队共享 · 所有用户',
      shared: '团队共享 · {count} 人',
      enable: '已开启多用户。请在门户访问中添加成员。',
      disable: '多用户已关闭，成员数据保留。消息网络仍暂停。',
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
      name: 'Name',
      status: 'Status',
      version: 'Version',
      user: 'Assigned to',
      actions: 'Actions',
      open: 'Open admin view',
      access: 'Portal access',
      unpublished: 'Unassigned',
      all: 'Team access · All users',
      shared: 'Team access · {count}',
      enable: 'Team access enabled. Add members under Portal access.',
      disable:
        'Team access disabled. Member data retained. Messaging remains paused.',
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
const canReadMembers = ref(false);
const names = ref<Record<string, string>>({});
const notice = ref('');
async function authorize() {
  const { permissions } = await adminApi.membership();
  if (!permissions.includes(manageAgentsPermission))
    throw new ApiError({
      status: 403,
      code: 'common.forbidden',
      title: 'Forbidden',
    });
  canReadMembers.value = permissions.includes('org.members.read');
  return true;
}
const { items, loading, error, refresh, open, opening, failures, clear } =
  useCloudAgents(apiClient, 'admin', authorize);
const selected = computed(() =>
  items.value.find((agent) => agent.instanceId === route.query.instanceId),
);

watch(items, async (agents, _, onCleanup) => {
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
  notice.value = '';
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
  notice.value = items.value.some(
    (agent) =>
      agent.instanceId === instanceId && agent.accessVersion === accessVersion,
  )
    ? (action ?? 'updated')
    : 'readback';
}
function invalidated(reason: 'forbidden' | 'changed' | 'uncertain') {
  clear();
  notice.value = '';
  error.value = reason;
  void select();
}
onMounted(reload);
</script>

<template>
  <RuntimeModuleShell>
    <div class="agent-toolbar">
      <p v-if="notice" role="status">{{ t(notice) }}</p>
      <ElButton data-refresh-agents :disabled="loading" @click="reload"
        ><AdminRefreshIcon />{{ t(error ? 'retry' : 'refresh') }}</ElButton
      >
    </div>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <p v-else-if="error" role="alert">
      {{ t(error, { permission: manageAgentsPermission }) }}
    </p>
    <template v-else>
      <p v-if="route.query.instanceId !== undefined && !selected" role="alert">
        {{ t('missing') }}
      </p>
      <p v-if="!items.length" role="status">{{ t('empty') }}</p>
      <table v-else class="agents">
        <thead>
          <tr>
            <th scope="col">{{ t('name') }}</th>
            <th scope="col">{{ t('status') }}</th>
            <th scope="col">{{ t('version') }}</th>
            <th scope="col">{{ t('user') }}</th>
            <th scope="col">{{ t('actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="agent in items" :key="agent.instanceId">
            <th scope="row" :title="agent.instanceId">{{ agent.name }}</th>
            <td>
              <AdminStatus
                :tone="agent.status === 'ready' ? 'ok' : 'neutral'"
                :label="t(agent.status)"
              />
            </td>
            <td :data-label="t('version')">
              <details v-if="agent.imageId">
                <summary :title="agent.imageId">
                  <code>{{ agent.imageId.slice(7, 19) }}</code>
                </summary>
                <code class="full-id">{{ agent.imageId }}</code>
              </details>
              <span v-else>—</span>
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
    <AgentSharing
      v-if="selected && route.query.sharing !== undefined"
      :key="route.fullPath"
      :agent="selected"
      :action="route.query.sharing"
      :version="route.query.accessVersion"
      @close="select()"
      @saved="saved"
    />
    <AgentAccess
      v-else-if="selected"
      :key="selected.instanceId"
      :agent="selected"
      :member-name="selected.memberId ? names[selected.memberId] : undefined"
      :can-read-members="canReadMembers"
      @close="select()"
      @saved="saved"
      @invalidated="invalidated"
    />
  </RuntimeModuleShell>
</template>

<style scoped>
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
summary {
  cursor: pointer;
  white-space: nowrap;
}
summary:focus-visible {
  outline: 2px solid var(--auriga-focus);
}
.full-id {
  display: block;
  max-width: 14rem;
  user-select: all;
  margin-top: 0.4rem;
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
