<script setup lang="ts">
import { useAuditNames } from '../admin/useMemberNames';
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
import { refreshAccessKey } from '../admin/adminEntry';
import { adminApi } from '../admin/api';
import { agentAccessKey, iconPaths } from '../admin/navigation';
import '../admin/overview/overview.css';

const refreshIcon = 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6';
const warnIcon =
  'M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z';
const lockIcon = 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v10H6z';
const alertIcon = 'M12 8v5M12 16h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z';
const chevronIcon = 'M9 18l6-6-6-6';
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
      noMetrics: '当前账号没有可查看的概览数据。如需管理权限，请联系管理员。',
      failed: '暂时无法获取数据',
      unauthenticated: '会话已过期',
      partialFail: '部分数据未能刷新，已保留可读取模块',
      members: '成员总数',
      models: '模型供应商',
      membersHint: '成员与权限',
      modelsHint: '{pools} 模型池 · {models} 路由模型',
      runtime: '运行环境',
      todos: '待处理事项',
      todosEmpty: '当前没有需要处理的事项',
      todosUnavailable: '待办数据暂时不可用',
      usage: '模型用量',
      usageDetail: '用量明细',
      usageScope:
        '仅统计平台中转请求。每条记录计一次，失败也计入。重试产生新记录时才另计，请求数可能多于消息数。',
      usageWindow: '近 7 个 UTC 自然日（含今天）',
      usagePartial: '只显示最近读取的记录，完整趋势暂不可用',
      usageEmpty: '最近 7 天暂无中转站用量记录',
      usageFailed: '暂时无法获取用量数据',
      requests: '请求数',
      inputTokens: '输入 Token',
      outputTokens: '输出 Token',
      resources: '资源治理',
      published: '已发布 {count}',
      pending: '待审核 {count}',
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
      devices: '消息网络',
      field: '现场终端',
      system: '系统 DSH',
      cloudMain: '云端主进程',
      cloudMember: '云端成员工作区',
      client: '其他客户端',
      plugins: '插件',
      skills: '技能',
      pendingPluginReviews: '待审核插件',
      pendingSkillReviews: '待审核技能',
      activeInvitations: '有效邀请',
      approvedPlugin: '待发布插件',
      approvedSkill: '待发布技能',
      pendingInstalls: '待审批安装申请',
      status: {
        active: '启用',
        disabled: '停用',
        offboarded: '已离职',
        unknown: '未知',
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
      noMetrics:
        'No dashboard data is available to this account. Contact an administrator for access.',
      failed: 'Temporarily unavailable',
      unauthenticated: 'Session expired',
      partialFail: 'Some modules failed to refresh; readable data is kept',
      members: 'Members',
      models: 'Model providers',
      membersHint: 'Members & access',
      modelsHint: '{pools} pools · {models} routed models',
      runtime: 'Runtime environment',
      todos: 'Action items',
      todosEmpty: 'No open admin actions',
      todosUnavailable: 'Action items temporarily unavailable',
      usage: 'Model usage',
      usageDetail: 'Usage details',
      usageScope:
        'Each platform relay record counts once, including failures. A retry counts separately only if it creates a new record, so requests can outnumber messages.',
      usageWindow: 'Last 7 UTC calendar days including today',
      usagePartial:
        'Only the latest records are counted. The full trend is unavailable.',
      usageEmpty: 'No relay usage in the last 7 days',
      usageFailed: 'Usage data is temporarily unavailable',
      requests: 'Requests',
      inputTokens: 'Input tokens',
      outputTokens: 'Output tokens',
      resources: 'Resource governance',
      published: '{count} published',
      pending: '{count} pending review',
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
      devices: 'Message network',
      field: 'Field terminals',
      system: 'System DSH',
      cloudMain: 'Cloud main processes',
      cloudMember: 'Cloud member workspaces',
      client: 'Other clients',
      plugins: 'Plugins',
      skills: 'Skills',
      pendingPluginReviews: 'Pending plugin reviews',
      pendingSkillReviews: 'Pending skill reviews',
      activeInvitations: 'Active invitations',
      approvedPlugin: 'Plugins awaiting publication',
      approvedSkill: 'Skills awaiting publication',
      pendingInstalls: 'Pending install requests',
      status: {
        active: 'Active',
        disabled: 'Disabled',
        offboarded: 'Offboarded',
        unknown: 'Unknown',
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
  return t(key);
}

const refreshAccess = inject(refreshAccessKey, () => adminApi.membership());
const agentAccess = inject(agentAccessKey, undefined);
const rows = computed(() => {
  const active = runtimeRows(data.value);
  if (agentAccess?.value)
    active.unshift({ key: 'agents', path: '/runtime/agents' });
  return active;
});
const noMetrics = computed(
  () =>
    !loading.value &&
    !rows.value.length &&
    [
      data.value.members,
      data.value.invitations,
      data.value.models,
      data.value.todos,
      data.value.usage,
      data.value.resources,
      data.value.audit,
    ].every((x) => x.state === 'idle'),
);
const showPartialNotice = computed(
  () => !loading.value && data.value.partialFailures > 0 && !!notice.value,
);
const canOpenAudit = computed(
  () =>
    data.value.audit.state === 'ready' ||
    (data.value.audit.state === 'error' &&
      data.value.audit.error !== 'forbidden'),
);

const canReadMembers = ref(false);
const { actorLabel } = useAuditNames(
  () => data.value.audit.data ?? [],
  () => canReadMembers.value,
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
    const { permissions } = await refreshAccess();
    if (current !== version) return;
    const next = await loadOverview(controller.signal, permissions);
    if (current !== version) return;
    canReadMembers.value = permissions.includes('org.members.read');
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

    <p v-if="!loading && !data.updatedAt" role="alert">{{ notice }}</p>
    <p v-if="noMetrics" role="status">{{ t('noMetrics') }}</p>
    <div
      v-if="data.updatedAt"
      class="overview-metrics"
      data-testid="overview-metrics"
    >
      <MetricCard
        v-if="data.members.state !== 'idle'"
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
        v-if="data.invitations.state !== 'idle'"
        data-summary="invitations"
        :title="t('activeInvitations')"
        :value="data.invitations.data"
        :loading="data.invitations.state === 'loading'"
        :error="errText(data.invitations.error)"
        :icon-path="iconPaths.members"
        to="/invitations?status=active"
      />
      <MetricCard
        v-if="data.models.state !== 'idle'"
        data-summary="models"
        :title="t('models')"
        :value="data.models.data?.providers"
        :hint="
          data.models.data
            ? t('modelsHint', {
                pools: data.models.data.pools,
                models: data.models.data.models,
              })
            : ''
        "
        :loading="data.models.state === 'loading'"
        :error="errText(data.models.error)"
        :icon-path="iconPaths.models"
        to="/models/relay"
      />
    </div>

    <div v-if="data.updatedAt" class="overview-split">
      <DashboardSection v-if="rows.length" :title="t('runtime')">
        <ul class="overview-rows">
          <li v-for="row in rows" :key="row.key">
            <RouterLink class="overview-row" :to="row.path">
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
                <path :d="iconPaths.runtime" />
              </svg>
              <div class="overview-row__body">
                <span class="overview-row__title">{{
                  runtimeTitle(row.key)
                }}</span>
                <span v-if="row.error" class="overview-row__meta">{{
                  errText(row.error)
                }}</span>
                <span v-else-if="row.loading" class="overview-row__meta">{{
                  t('loading')
                }}</span>
                <span
                  v-else-if="row.buckets?.length"
                  class="overview-row__meta"
                >
                  {{
                    row.buckets
                      .map((b) => t(b.key) + ' ' + formatNumber(b.count))
                      .join(' · ')
                  }}
                </span>
              </div>
              <span
                v-if="row.key !== 'agents' && !row.error && !row.loading"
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

      <DashboardSection v-if="data.todos.state !== 'idle'" :title="t('todos')">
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
                <path :d="iconPaths.resources" />
              </svg>
              <div class="overview-row__body">
                <span class="overview-row__title">{{ t(item.key) }}</span>
              </div>
              <span v-if="item.error" role="alert" class="overview-row__meta">{{
                errText(item.error)
              }}</span>
              <strong v-else class="overview-row__value" data-tone="warn">{{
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

    <div v-if="data.updatedAt" class="overview-split">
      <DashboardSection
        v-if="data.usage.state !== 'idle'"
        :title="t('usage')"
        :action-label="t('usageDetail')"
        :action-to="data.usage.state === 'ready' ? '/models/usage' : undefined"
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
            <div>
              {{
                data.usage.error === 'failed'
                  ? t('usageFailed')
                  : errText(data.usage.error)
              }}
            </div>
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
            v-if="
              data.usage.data.requests > 0 && data.usage.data.windowComplete
            "
            :days="data.usage.data.days"
          />
          <p v-else-if="data.usage.data.windowComplete" class="overview-note">
            {{ t('usageEmpty') }}
          </p>
        </template>
      </DashboardSection>

      <DashboardSection
        v-if="data.resources.state !== 'idle'"
        :title="t('resources')"
      >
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
              :to="
                row.total.state === 'idle' ? row.path + '/published' : row.path
              "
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
                <path :d="iconPaths.resources" />
              </svg>
              <div class="overview-row__body">
                <span class="overview-row__title">{{ t(row.key) }}</span>
                <span
                  v-if="row.published.state !== 'idle'"
                  class="overview-row__meta"
                >
                  {{
                    row.published.error
                      ? errText(row.published.error)
                      : t('published', { count: row.published.data })
                  }}
                </span>
              </div>
              <span v-if="row.total.error" class="overview-row__meta">{{
                errText(row.total.error)
              }}</span>
              <span
                v-else-if="row.total.state === 'ready'"
                class="overview-row__value"
                >{{ formatNumber(row.total.data) }}</span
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
    </div>

    <DashboardSection
      v-if="data.updatedAt && data.audit.state !== 'idle'"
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
              <td :title="row.actor.id">{{ actorLabel(row.actor) }}</td>
              <td>{{ t(row.result) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </DashboardSection>
  </section>
</template>
