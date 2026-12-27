<script setup lang="ts">
import { onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { cloudAgentMessages, useCloudAgents } from '@auriga/shared';
import { apiClient } from '../api';

const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      ...cloudAgentMessages['zh-CN'],
      title: '云端工作台',
      personal: '个人独享',
      shared: '团队共享',
      enter: '进入工作台',
      reconnectTitle: '工作台访问失效或一直显示“重新连接中”？',
      reconnectHelp:
        '如果有未发送的草稿，请先复制到安全位置。找到原来的助手，选择“进入工作台”。确认新标签页可用后，再关闭旧页。若找不到助手，请先刷新，再联系管理员核对访问权限。',
      empty: '暂时没有可用的工作台。管理员为你开通访问后，刷新即可查看。',
    },
    en: {
      ...cloudAgentMessages.en,
      title: 'Cloud workspaces',
      personal: 'Personal',
      shared: 'Team access',
      enter: 'Open workspace',
      reconnectTitle: 'Access expired or workspace stuck reconnecting?',
      reconnectHelp:
        'Save any unsent draft somewhere safe first. Find the same agent here and choose Open workspace. Close the old tab only after the new one works. If the agent is missing, refresh and ask an administrator to check portal access.',
      empty:
        'No workspaces have been assigned to you yet. Refresh after your administrator grants access.',
    },
  },
});
const { items, loading, error, opening, failures, refresh, open } =
  useCloudAgents(apiClient, 'me');
onMounted(refresh);
</script>

<template>
  <section class="agent-section" :aria-busy="loading">
    <header class="agent-header">
      <h1>{{ t('title') }}</h1>
      <ElButton
        class="refresh-btn"
        data-refresh-agents
        :disabled="loading"
        @click="refresh"
      >
        <svg
          class="refresh-icon"
          :class="{ spinning: loading }"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M13.5 8a5.5 5.5 0 1 1-1.38-3.64M13.5 2.5v2.75h-2.75"
            stroke="currentColor"
            stroke-width="1.45"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span>{{ t(error ? 'retry' : 'refresh') }}</span>
      </ElButton>
    </header>

    <div v-if="loading" class="state-loading">
      <p class="loading-caption" role="status">{{ t('loading') }}</p>
      <div class="skeleton-list" aria-hidden="true">
        <div class="skeleton-row" />
        <div class="skeleton-row" />
      </div>
    </div>

    <div v-else-if="error" class="state-error" role="alert">
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="6.25"
          stroke="currentColor"
          stroke-width="1.4"
        />
        <path
          d="M8 5v3.5M8 10.8h.01"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>
      <span>{{ t(error) }}</span>
    </div>

    <div v-else-if="!items.length" class="state-empty" role="status">
      <div class="empty-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <rect
            x="4"
            y="5"
            width="16"
            height="14"
            rx="3.5"
            stroke="currentColor"
            stroke-width="1.5"
          />
          <path
            d="M9 11h.01M15 11h.01M9.5 14.8c.7.55 1.55.85 2.5.85s1.8-.3 2.5-.85"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        </svg>
      </div>
      <p>{{ t('empty') }}</p>
    </div>

    <ul v-else class="agent-list">
      <li v-for="agent in items" :key="agent.instanceId" class="agent-item">
        <div
          class="agent-icon"
          :class="agent.mode === 'shared' ? 'is-shared' : 'is-personal'"
          aria-hidden="true"
        >
          <svg
            width="34"
            height="34"
            viewBox="0 0 32 32"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M9 24H8a6 6 0 0 1-1-12 9 9 0 0 1 17 1 5.5 5.5 0 0 1 0 11h-2"
            />
            <path d="m12 18 4 4-4 4m6 0h5" />
          </svg>
        </div>

        <div class="agent-info">
          <strong class="agent-name">{{ agent.name }}</strong>
          <div class="agent-meta">
            <span class="status" :class="{ ready: agent.status === 'ready' }">
              {{ t(agent.status) }}
            </span>
            <span>{{
              t(agent.mode === 'shared' ? 'shared' : 'personal')
            }}</span>
          </div>
        </div>

        <ElButton
          class="open-btn"
          data-open-agent
          type="primary"
          :aria-label="t('enter') + ' ' + agent.name"
          :disabled="agent.status !== 'ready' || opening.has(agent.instanceId)"
          @click="open(agent)"
        >
          <span>{{
            t(opening.has(agent.instanceId) ? 'opening' : 'enter')
          }}</span>
        </ElButton>

        <p v-if="failures.has(agent.instanceId)" class="row-alert" role="alert">
          {{ t(failures.get(agent.instanceId)!) }}
        </p>
      </li>
    </ul>
    <details v-if="!loading && !error" class="workspace-recovery">
      <summary>{{ t('reconnectTitle') }}</summary>
      <p>{{ t('reconnectHelp') }}</p>
    </details>
  </section>
</template>

<style scoped>
.workspace-recovery {
  margin-top: 1rem;
  font-size: var(--auriga-font-md);
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.workspace-recovery summary {
  cursor: pointer;
  color: var(--auriga-text);
}
.workspace-recovery p {
  margin: 0.5rem 0 0;
  color: var(--auriga-muted);
  max-width: 46rem;
}
.agent-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  margin-bottom: 1.25rem;
}
h1 {
  font-size: clamp(21px, 4vw, 25px);
  font-weight: 650;
  letter-spacing: -0.025em;
  line-height: 1.25;
  margin: 0;
  color: var(--auriga-text);
}
.refresh-btn,
.refresh-btn:disabled {
  padding: 0 4px;
  height: 36px;
  border: none;
  background: transparent;
  color: var(--auriga-muted);
}
.refresh-btn:hover:not(:disabled) {
  background: var(--auriga-field-hover);
  color: var(--auriga-text);
}
.refresh-icon {
  margin-right: 6px;
}
.refresh-icon.spinning {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.state-loading {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
.loading-caption {
  margin: 0;
  font-size: var(--auriga-font-sm);
  color: var(--auriga-muted);
}
.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}
.skeleton-row {
  height: 68px;
  border-radius: 12px;
  border: 1px solid var(--auriga-border);
  background: linear-gradient(
    90deg,
    var(--auriga-field-bg) 0%,
    var(--auriga-field-hover) 50%,
    var(--auriga-field-bg) 100%
  );
  background-size: 200% 100%;
  animation: shimmer 1.4s ease-in-out infinite;
}
@keyframes shimmer {
  0% {
    background-position: 100% 0;
  }
  100% {
    background-position: -100% 0;
  }
}

.state-error {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.85rem 1rem;
  border-radius: var(--auriga-radius-sm);
  border: 1px solid rgba(224, 140, 140, 0.28);
  background: var(--auriga-danger-soft);
  color: var(--auriga-danger);
  font-size: var(--auriga-font-md);
}
.state-error svg {
  flex-shrink: 0;
}

.state-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 0.75rem;
  padding: 2.25rem 1.25rem;
  border-radius: 12px;
  border: 1px dashed var(--auriga-border-strong);
  background: var(--auriga-field-bg);
}
.empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  color: var(--auriga-muted);
  background: var(--auriga-field-hover);
  border: 1px solid var(--auriga-border);
}
.state-empty p {
  margin: 0;
  max-width: 28rem;
  font-size: var(--auriga-font-md);
  color: var(--auriga-muted);
  line-height: 1.6;
}

.agent-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}
.agent-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 0.5rem 1rem;
  align-items: center;
  padding: 30px;
  border-radius: 15px;
  border: 1px solid var(--portal-row-border);
  background: var(--portal-row-bg);
}
.agent-icon {
  display: grid;
  place-items: center;
  width: 54px;
  height: 54px;
  border-radius: 14px;
}
.agent-icon.is-personal {
  color: var(--portal-personal);
  background: rgba(47, 110, 157, 0.14);
}
.agent-icon.is-shared {
  color: var(--portal-ready);
  background: rgba(34, 150, 128, 0.16);
}
.agent-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.agent-name {
  overflow-wrap: anywhere;
  font-size: clamp(18px, 3vw, 21px);
  font-weight: 600;
  line-height: 1.35;
  color: var(--auriga-text);
}
.agent-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 16px;
  color: var(--auriga-muted);
  font-size: 14px;
}
.status {
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
  font-size: 14px;
  font-weight: 500;
  color: var(--auriga-muted);
}
.status::before {
  content: '';
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: transparent;
  border: 1.5px solid currentColor;
  flex-shrink: 0;
}
.status.ready {
  color: var(--portal-ready);
}
.status.ready::before {
  background: currentColor;
}
.open-btn {
  height: 42px;
  padding: 0 19px;
  border-radius: 8px;
  border: none;
  background: #2860d8;
  color: white;
}
.open-btn:hover:not(:disabled),
.open-btn:focus-visible {
  background: #1e51c0;
  color: white;
}
.open-btn:disabled {
  opacity: 0.72;
  background: var(--auriga-field-hover);
  border-color: var(--auriga-border-strong);
  color: var(--auriga-muted);
  box-shadow: none;
}
.row-alert {
  grid-column: 1 / -1;
  margin: 0.25rem 0 0;
  padding: 0.5rem 0.75rem;
  border-radius: 8px;
  background: var(--auriga-danger-soft);
  color: var(--auriga-danger);
  font-size: var(--auriga-font-sm);
}

@media (max-width: 600px) {
  .agent-item {
    grid-template-columns: auto minmax(0, 1fr);
    padding: 20px;
  }
  .open-btn {
    grid-column: 1 / -1;
    width: 100%;
    min-height: 40px;
    margin-top: 0.25rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .skeleton-row,
  .refresh-icon.spinning {
    animation: none;
  }
}
</style>
