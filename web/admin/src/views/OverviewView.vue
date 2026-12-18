<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import MetricCard from '../admin/overview/MetricCard.vue';
import DashboardSection from '../admin/overview/DashboardSection.vue';
import UsageSparkline from '../admin/overview/UsageSparkline.vue';
import {
  emptyOverview,
  loadOverview,
  runtimeRows,
  type OverviewData,
} from '../admin/overview/loadOverview';
import { hasCloudAgents } from '@auriga/shared';
import {
  agentAccessKey,
  headquartersAccessKey,
  iconPaths,
} from '../admin/navigation';
import '../admin/overview/overview.css';

const refreshIcon = 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6';
const warnIcon =
  'M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z';
const lockIcon = 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v10H6z';
const alertIcon = 'M12 8v5M12 16h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z';
const chevronIcon = 'M9 18l6-6-6-6';
const todoIcons: Record<string, string> = {
  pendingReviews: iconPaths.resources,
  pendingPluginReviews: iconPaths.resources,
  pendingSkillReviews: iconPaths.resources,
  activeInvitations: iconPaths.members,
  offlineNodes: iconPaths.runtime,
  failedInstances: iconPaths.runtime,
};
const resourceIcons: Record<string, string> = {
  plugins: iconPaths.resources,
  skills: iconPaths.resources,
  tools: iconPaths.resources,
};
const runtimeIcons: Record<string, string> = {
  nodes: iconPaths.runtime,
  instances: iconPaths.runtime,
  devices: iconPaths.runtime,
  headquarters: iconPaths.ops,
};

const { t, te, locale } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      agents: 'Agent',
      title: '概览',
      subtitle: '平台资源、运行状态与管理动态',
      refresh: '刷新',
      retry: '重试',
      updated: '最近更新',
      loading: '读取中…',
      forbidden: '当前账户无此权限',
      failed: '暂时无法获取数据',
      unauthenticated: '会话已过期',
      partialFail: '部分数据未能刷新，已保留可读取模块',
      members: '成员总数',
      nodes: '运行节点',
      instances: '成员实例',
      models: '模型供应商',
      membersHint: '成员与权限',
      nodesHint: '运行节点',
      instancesHint: '成员实例',
      instancesEmpty: '暂无实例',
      modelsHint: '{pools} 模型池 · {models} 路由模型',
      runtime: '运行环境',
      todos: '待处理事项',
      todosEmpty: '当前没有需要处理的事项',
      todosUnavailable: '待办数据暂时不可用',
      usage: '模型用量',
      usageDetail: '用量明细',
      usageScope: '用量仅包含经过平台中转站的调用',
      usageWindow: '最近 7 天',
      usagePartial:
        '接口无日期聚合，当前为有上限抽样；完整趋势需后端按日汇总能力',
      usageEmpty: '最近 7 天暂无中转站用量记录',
      usageFailed: '暂时无法获取用量数据',
      requests: '调用次数',
      inputTokens: '输入 Token',
      outputTokens: '输出 Token',
      resources: '资源治理',
      published: '已发布 {count}',
      pending: '待审核 {count}',
      unavailable: '流程尚未开放',
      audit: '近期活动',
      auditAll: '全部审计',
      auditEmpty: '暂无审计事件',
      auditForbidden: '当前账户无审计查看权限',
      auditActor: '操作人',
      auditAction: '操作事件',
      auditResult: '结果',
      auditTime: '时间',
      success: '成功',
      failure: '失败',
      denied: '拒绝',
      headquarters: '总部 Agent · 系统 DSH',
      devices: '现场终端',
      plugins: '插件',
      skills: '技能',
      tools: '托管工具',
      pendingReviews: '待审核资源',
      pendingPluginReviews: '待审核插件',
      pendingSkillReviews: '待审核技能',
      activeInvitations: '待处理邀请',
      offlineNodes: '离线节点',
      failedInstances: '异常实例',
      status: {
        active: '启用',
        disabled: '停用',
        offboarded: '已离职',
        online: '在线',
        offline: '离线',
        draining: '排水中',
        revoked: '已吊销',
        unknown: '未知',
        running: '运行中',
        failed: '失败',
        pending_restart: '待重启',
        starting: '启动中',
        stopping: '停止中',
        stopped: '已停止',
        scheduling: '调度中',
        preparing: '准备中',
        migrating: '迁移中',
        deleting: '删除中',
        absent: '未部署',
      },
    },
    en: {
      agents: 'Agents',
      title: 'Overview',
      subtitle: 'Platform resources, runtime health, and admin activity',
      refresh: 'Refresh',
      retry: 'Retry',
      updated: 'Last updated',
      loading: 'Loading…',
      forbidden: 'No permission for this account',
      failed: 'Temporarily unavailable',
      unauthenticated: 'Session expired',
      partialFail: 'Some modules failed to refresh; readable data is kept',
      members: 'Members',
      nodes: 'Runtime nodes',
      instances: 'Member instances',
      models: 'Model providers',
      membersHint: 'Members & access',
      nodesHint: 'Runtime nodes',
      instancesHint: 'Member instances',
      instancesEmpty: 'No instances',
      modelsHint: '{pools} pools · {models} routed models',
      runtime: 'Runtime environment',
      todos: 'Action items',
      todosEmpty: 'No open admin actions',
      todosUnavailable: 'Action items temporarily unavailable',
      usage: 'Model usage',
      usageDetail: 'Usage details',
      usageScope: 'Counts only calls that passed through the platform relay',
      usageWindow: 'Last 7 days',
      usagePartial:
        'No date-bounded aggregate API; this is a capped sample. Daily totals need a backend rollup',
      usageEmpty: 'No relay usage in the last 7 days',
      usageFailed: 'Usage data is temporarily unavailable',
      requests: 'Calls',
      inputTokens: 'Input tokens',
      outputTokens: 'Output tokens',
      resources: 'Resource governance',
      published: '{count} published',
      pending: '{count} pending review',
      unavailable: 'Workflow not open yet',
      audit: 'Recent activity',
      auditAll: 'Full audit log',
      auditEmpty: 'No audit events',
      auditForbidden: 'This account cannot view audit events',
      auditActor: 'Actor',
      auditAction: 'Action',
      auditResult: 'Result',
      auditTime: 'Time',
      success: 'Success',
      failure: 'Failure',
      denied: 'Denied',
      headquarters: 'Headquarters Agent · System DSH',
      devices: 'Field terminals',
      plugins: 'Plugins',
      skills: 'Skills',
      tools: 'Hosted tools',
      pendingReviews: 'Pending resource reviews',
      pendingPluginReviews: 'Pending plugin reviews',
      pendingSkillReviews: 'Pending skill reviews',
      activeInvitations: 'Open invitations',
      offlineNodes: 'Offline nodes',
      failedInstances: 'Failed instances',
      status: {
        active: 'Active',
        disabled: 'Disabled',
        offboarded: 'Offboarded',
        online: 'Online',
        offline: 'Offline',
        draining: 'Draining',
        revoked: 'Revoked',
        unknown: 'Unknown',
        running: 'Running',
        failed: 'Failed',
        pending_restart: 'Pending restart',
        starting: 'Starting',
        stopping: 'Stopping',
        stopped: 'Stopped',
        scheduling: 'Scheduling',
        preparing: 'Preparing',
        migrating: 'Migrating',
        deleting: 'Deleting',
        absent: 'Absent',
      },
    },
  },
});

const data = ref<OverviewData>(emptyOverview());
const loading = ref(false);
const notice = ref('');
let version = 0;
let controller: globalThis.AbortController | undefined;

function errText(code?: string) {
  if (code === 'forbidden') return t('forbidden');
  if (code === 'unauthenticated') return t('unauthenticated');
  if (code) return t('failed');
  return undefined;
}

function statusLabel(key: string) {
  const path = `status.${key}`;
  return te(path) ? t(path) : key;
}

function formatTime(value?: string) {
  if (!value) return '—';
  return new Date(value).toLocaleString(locale.value);
}

function formatNumber(value: number | null | undefined) {
  if (value === null || value === undefined) return '—';
  return value.toLocaleString(locale.value);
}

function runtimeTitle(key: string) {
  if (key === 'devices') return t('devices');
  if (key === 'headquarters') return t('headquarters');
  return t(key);
}

function instancesHint() {
  const total = data.value.instances.data?.total;
  if (total === 0) return t('instancesEmpty');
  return t('instancesHint');
}

const cloud = hasCloudAgents();
const headquartersAccess = inject(headquartersAccessKey, undefined);
const agentAccess = inject(agentAccessKey, undefined);
const rows = computed(() => {
  const all = runtimeRows(data.value);
  if (!cloud)
    return all.filter(
      (row) => row.key !== 'headquarters' || headquartersAccess?.value,
    );
  const active = all.filter((row) => row.key === 'devices');
  if (agentAccess?.value)
    active.unshift({ key: 'agents', path: '/runtime/agents' });
  return active;
});
const showPartialNotice = computed(
  () => !loading.value && data.value.partialFailures > 0 && !!notice.value,
);
const canOpenAudit = computed(
  () =>
    data.value.audit.state === 'ready' ||
    (data.value.audit.state === 'error' &&
      data.value.audit.error !== 'forbidden'),
);

async function reload() {
  if (loading.value) return;
  const current = ++version;
  controller?.abort();
  controller = new globalThis.AbortController();
  loading.value = true;
  notice.value = '';
  data.value = emptyOverview();
  try {
    const next = await loadOverview(controller.signal);
    if (current !== version) return;
    data.value = next;
    notice.value = next.partialFailures > 0 ? t('partialFail') : '';
  } catch (error) {
    if (current !== version) return;
    if ((error as { name?: string })?.name === 'AbortError') return;
    notice.value = t('failed');
  } finally {
    if (current === version) loading.value = false;
  }
}

onMounted(reload);
onBeforeUnmount(() => {
  version++;
  controller?.abort();
});
</script>

<template>
  <section class="overview-page">
    <header class="resource-head overview-head">
      <div>
        <h1>{{ t('title') }}</h1>
        <p>{{ t('subtitle') }}</p>
      </div>
      <div class="overview-head__actions">
        <span class="overview-updated">
          {{ t('updated') }}：{{ formatTime(data.updatedAt) }}
        </span>
        <ElButton :loading="loading" :disabled="loading" @click="reload">
          <svg
            class="overview-refresh-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="refreshIcon" />
          </svg>
          {{ t('refresh') }}
        </ElButton>
      </div>
    </header>
    <p
      v-if="showPartialNotice"
      class="overview-notice"
      data-tone="warn"
      role="alert"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path :d="warnIcon" />
      </svg>
      <span>{{ notice }}</span>
    </p>

    <div
      class="overview-metrics"
      :class="{ cloud }"
      data-testid="overview-metrics"
    >
      <MetricCard
        data-summary="members"
        :title="t('members')"
        :value="data.members.data?.total"
        :hint="t('membersHint')"
        :buckets="data.members.data?.buckets"
        :bucket-label="statusLabel"
        :loading="data.members.state === 'loading'"
        :error="errText(data.members.error)"
        :icon-path="iconPaths.members"
        to="/members"
      />
      <MetricCard
        v-if="!cloud"
        data-summary="nodes"
        :title="t('nodes')"
        :value="data.nodes.data?.total"
        :hint="t('nodesHint')"
        :buckets="data.nodes.data?.buckets"
        :bucket-label="statusLabel"
        :loading="data.nodes.state === 'loading'"
        :error="errText(data.nodes.error)"
        :icon-path="iconPaths.runtime"
        to="/nodes"
      />
      <MetricCard
        v-if="!cloud"
        data-summary="instances"
        :title="t('instances')"
        :value="data.instances.data?.total"
        :hint="instancesHint()"
        :buckets="data.instances.data?.buckets"
        :bucket-label="statusLabel"
        :loading="data.instances.state === 'loading'"
        :error="errText(data.instances.error)"
        :icon-path="iconPaths.runtime"
        to="/instances"
      />
      <MetricCard
        data-summary="models"
        :title="t('models')"
        :value="data.models.data?.providers"
        :hint="
          data.models.data
            ? t('modelsHint', {
                pools: data.models.data.pools,
                models: data.models.data.models,
              })
            : t('modelsHint', { pools: 0, models: 0 })
        "
        :loading="data.models.state === 'loading'"
        :error="errText(data.models.error)"
        :icon-path="iconPaths.models"
        to="/models/relay"
      />
    </div>

    <div class="overview-split">
      <DashboardSection :title="t('runtime')">
        <ul class="overview-rows">
          <li v-for="row in rows" :key="row.key">
            <RouterLink
              class="overview-row"
              :class="{ 'is-muted': row.unavailable }"
              :to="row.path"
            >
              <svg
                class="overview-row__icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.75"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="runtimeIcons[row.key] || iconPaths.runtime" />
              </svg>
              <div class="overview-row__body">
                <span class="overview-row__title">{{
                  runtimeTitle(row.key)
                }}</span>
                <span v-if="row.unavailable" class="overview-row__meta">{{
                  t('unavailable')
                }}</span>
                <span v-else-if="row.error" class="overview-row__meta">{{
                  errText(row.error)
                }}</span>
                <span v-else-if="row.loading" class="overview-row__meta">{{
                  t('loading')
                }}</span>
              </div>
              <span
                v-if="
                  row.key !== 'agents' &&
                  !row.unavailable &&
                  !row.error &&
                  !row.loading
                "
                class="overview-row__value"
                >{{ formatNumber(row.total) }}</span
              >
              <svg
                class="overview-row__chevron"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path :d="chevronIcon" />
              </svg>
            </RouterLink>
          </li>
        </ul>
      </DashboardSection>

      <DashboardSection :title="t('todos')">
        <div
          v-if="data.todos.state === 'loading'"
          class="overview-state"
          role="status"
        >
          <span>{{ t('loading') }}</span>
        </div>
        <div
          v-else-if="data.todos.state === 'error'"
          class="overview-state"
          role="alert"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path :d="alertIcon" />
          </svg>
          <span>{{ errText(data.todos.error) || t('todosUnavailable') }}</span>
        </div>
        <div
          v-else-if="!data.todos.data?.length"
          class="overview-state"
          role="status"
        >
          <span>{{ t('todosEmpty') }}</span>
        </div>
        <ul v-else class="overview-rows">
          <li v-for="item in data.todos.data" :key="item.key">
            <RouterLink class="overview-row" :to="item.path">
              <svg
                class="overview-row__icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.75"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="todoIcons[item.key] || iconPaths.overview" />
              </svg>
              <div class="overview-row__body">
                <span class="overview-row__title">{{ t(item.key) }}</span>
              </div>
              <strong class="overview-row__value" :data-tone="item.tone">{{
                item.count
              }}</strong>
              <svg
                class="overview-row__chevron"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path :d="chevronIcon" />
              </svg>
            </RouterLink>
          </li>
        </ul>
      </DashboardSection>
    </div>

    <div class="overview-split">
      <DashboardSection
        :title="t('usage')"
        :action-label="t('usageDetail')"
        action-to="/models/usage"
      >
        <p class="overview-note">{{ t('usageScope') }}</p>
        <div
          v-if="data.usage.state === 'loading'"
          class="overview-state"
          role="status"
        >
          <span>{{ t('loading') }}</span>
        </div>
        <div
          v-else-if="data.usage.state === 'error'"
          class="overview-state"
          data-tone="danger"
          role="alert"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path :d="alertIcon" />
          </svg>
          <div>
            <div>{{ t('usageFailed') }}</div>
            <div class="overview-state__actions">
              <button type="button" :disabled="loading" @click="reload">
                {{ t('retry') }}
              </button>
            </div>
          </div>
        </div>
        <template v-else-if="data.usage.data">
          <div class="overview-usage__stats">
            <div>
              <span>{{ t('requests') }}</span>
              <strong>{{ formatNumber(data.usage.data.requests) }}</strong>
            </div>
            <div>
              <span>{{ t('inputTokens') }}</span>
              <strong>{{ formatNumber(data.usage.data.inputTokens) }}</strong>
            </div>
            <div>
              <span>{{ t('outputTokens') }}</span>
              <strong>{{ formatNumber(data.usage.data.outputTokens) }}</strong>
            </div>
          </div>
          <p class="overview-note">
            {{ t('usageWindow') }}
            <template v-if="!data.usage.data.windowComplete">
              · {{ t('usagePartial') }}
            </template>
          </p>
          <UsageSparkline
            v-if="data.usage.data.requests > 0"
            :days="data.usage.data.days"
          />
          <p v-else class="overview-note">{{ t('usageEmpty') }}</p>
        </template>
      </DashboardSection>

      <DashboardSection :title="t('resources')">
        <div
          v-if="data.resources.state === 'loading'"
          class="overview-state"
          role="status"
        >
          <span>{{ t('loading') }}</span>
        </div>
        <div
          v-else-if="data.resources.state === 'error'"
          class="overview-state"
          data-tone="danger"
          role="alert"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path :d="alertIcon" />
          </svg>
          <span>{{ errText(data.resources.error) }}</span>
        </div>
        <ul v-else class="overview-rows">
          <li v-for="row in data.resources.data" :key="row.key">
            <RouterLink
              class="overview-row"
              :class="{ 'is-muted': row.unavailable }"
              :to="row.path"
            >
              <svg
                class="overview-row__icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.75"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="resourceIcons[row.key] || iconPaths.resources" />
              </svg>
              <div class="overview-row__body">
                <span class="overview-row__title">{{ t(row.key) }}</span>
                <span v-if="row.unavailable" class="overview-row__meta">{{
                  t('unavailable')
                }}</span>
                <span v-else class="overview-row__meta">
                  {{ t('published', { count: row.published ?? 0 }) }}
                  <template v-if="(row.pending ?? 0) > 0">
                    · {{ t('pending', { count: row.pending }) }}
                  </template>
                </span>
              </div>
              <span v-if="!row.unavailable" class="overview-row__value">{{
                formatNumber(row.total)
              }}</span>
              <svg
                class="overview-row__chevron"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path :d="chevronIcon" />
              </svg>
            </RouterLink>
          </li>
        </ul>
      </DashboardSection>
    </div>

    <DashboardSection
      :title="t('audit')"
      :action-label="canOpenAudit ? t('auditAll') : undefined"
      :action-to="canOpenAudit ? '/audit' : undefined"
    >
      <div
        v-if="data.audit.state === 'loading'"
        class="overview-state"
        role="status"
      >
        <span>{{ t('loading') }}</span>
      </div>
      <div
        v-else-if="data.audit.error === 'forbidden'"
        class="overview-state"
        role="status"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path :d="lockIcon" />
        </svg>
        <span>{{ t('auditForbidden') }}</span>
      </div>
      <div
        v-else-if="data.audit.state === 'error'"
        class="overview-state"
        data-tone="danger"
        role="alert"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path :d="alertIcon" />
        </svg>
        <span>{{ errText(data.audit.error) }}</span>
      </div>
      <div
        v-else-if="!data.audit.data?.length"
        class="overview-state"
        role="status"
      >
        <span>{{ t('auditEmpty') }}</span>
      </div>
      <div v-else class="overview-audit">
        <table>
          <thead>
            <tr>
              <th>{{ t('auditTime') }}</th>
              <th>{{ t('auditAction') }}</th>
              <th>{{ t('auditActor') }}</th>
              <th>{{ t('auditResult') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in data.audit.data" :key="row.id">
              <td>{{ formatTime(row.time) }}</td>
              <td>{{ row.action }}</td>
              <td>{{ row.actor.id || row.actor.type || '—' }}</td>
              <td>{{ t(row.result) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </DashboardSection>
  </section>
</template>
