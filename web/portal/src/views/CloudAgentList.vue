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

    <ul v-else class="agent-list" :class="{ solo: items.length === 1 }">
      <li v-for="agent in items" :key="agent.instanceId" class="agent-item">
        <div
          v-if="items.length > 1"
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
            <span class="access-mode">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <circle cx="9" cy="8" r="3.5" />
                <path d="M2.5 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1" />
                <path
                  v-if="agent.mode === 'shared'"
                  d="M16 5a3.5 3.5 0 0 1 0 6.5M18 14.5a5 5 0 0 1 3.5 4.8v.7"
                />
              </svg>
              {{ t(agent.mode === 'shared' ? 'shared' : 'personal') }}</span
            >
          </div>
        </div>

        <ElButton
          class="open-btn"
          data-open-agent
          type="primary"
          :aria-label="t('enter') + ' ' + agent.name"
          :disabled="agent.status !== 'ready' || opening.has(agent.instanceId)"
          :aria-busy="opening.has(agent.instanceId)"
          @click="open(agent)"
        >
          <span>{{
            t(opening.has(agent.instanceId) ? 'opening' : 'enter')
          }}</span>
          <svg
            v-if="agent.status === 'ready' && !opening.has(agent.instanceId)"
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="1.9"
            aria-hidden="true"
          >
            <path
              d="M14 4h6v6m0-6L10 14M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"
            />
          </svg>
        </ElButton>

        <p v-if="failures.has(agent.instanceId)" class="row-alert" role="alert">
          {{ t(failures.get(agent.instanceId)!) }}
        </p>
      </li>
    </ul>
    <details v-if="!loading && !error" class="workspace-recovery">
      <summary>
        <svg
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="8" />
          <path d="M7.7 7.7a2.3 2.3 0 1 1 3.7 1.8Q10 10.5 10 11.5m0 2.4v.1" />
        </svg>
        {{ t('reconnectTitle') }}
        <svg
          class="caret"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m4 6 4 4 4-4" />
        </svg>
      </summary>
      <p>{{ t('reconnectHelp') }}</p>
    </details>
  </section>
</template>

<style scoped>
.workspace-recovery {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  color: var(--auriga-muted);
}
.workspace-recovery summary {
  display: flex;
  align-items: center;
  width: fit-content;
  gap: 7px;
  min-height: 34px;
  cursor: pointer;
  list-style: none;
}
.workspace-recovery summary::-webkit-details-marker {
  display: none;
}
.workspace-recovery svg {
  flex-shrink: 0;
}
.workspace-recovery[open] .caret {
  transform: rotate(180deg);
}
.workspace-recovery[open] summary,
.workspace-recovery summary:hover {
  color: var(--auriga-text);
}
.workspace-recovery p {
  margin: 4px 0 0 24px;
  max-width: 46rem;
  font-size: 14px;
}
.agent-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  margin-bottom: 16px;
}
h1 {
  font-size: clamp(22px, 4vw, 26px);
  font-weight: 650;
  letter-spacing: -0.025em;
  line-height: 1.25;
  margin: 0;
  color: var(--auriga-text);
}
.refresh-btn,
.refresh-btn:disabled {
  padding: 0 8px;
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
  height: 94px;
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
  background: var(--portal-row-bg);
  border-radius: 16px;
  box-shadow: inset 0 0 0 1px var(--portal-row-border);
}
.agent-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 0.5rem 1rem;
  align-items: center;
  padding: 22px 26px;
}
.agent-item + .agent-item {
  border-top: 1px solid var(--portal-row-border);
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
  font-size: 18px;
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
.access-mode {
  display: inline-flex;
  align-items: center;
  gap: 5px;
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
  padding: 0 18px;
  border-radius: 9px;
  border: none;
  background: var(--portal-action);
  color: var(--portal-action-text);
  font-size: 15px;
  font-weight: 600;
}
.open-btn svg {
  margin-left: 9px;
}
.open-btn:hover:not(:disabled),
.open-btn:focus-visible {
  background: var(--portal-action);
  color: var(--portal-action-text);
  filter: brightness(1.08);
}
.open-btn:disabled {
  background: var(--auriga-field-hover);
  color: var(--auriga-muted);
  box-shadow: none;
}
.open-btn:focus-visible,
.refresh-btn:focus-visible,
.workspace-recovery summary:focus-visible {
  outline: 2px solid var(--portal-link);
  outline-offset: 4px;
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

.solo .agent-item {
  --auriga-text: #fff;
  --auriga-muted: #d4e2f4;
  --portal-ready: #70f2c9;
  --portal-action: #68ebdb;
  --portal-action-text: #07342e;
  --portal-link: #fff;
  grid-template-columns: minmax(0, 1fr);
  justify-items: start;
  align-content: center;
  gap: 26px;
  box-sizing: border-box;
  min-height: 236px;
  padding: 34px 42% 34px 40px;
  border-radius: inherit;
  background:
    linear-gradient(90deg, #051a32b3, #051a3266 48%, transparent 70%),
    url('./observatory.webp') 77% 32% / cover no-repeat #071e38;
  box-shadow: inset 0 0 0 1px #bce6ff26;
}
.solo .agent-info {
  gap: 10px;
  max-width: 100%;
}
.solo .agent-name {
  font-size: clamp(22px, 3vw, 28px);
}
.solo .open-btn {
  height: 44px;
  padding: 0 22px;
}
.solo .open-btn:disabled {
  background: #223952;
}
.solo .row-alert {
  background: #321e2d;
  color: #ffd4d7;
}
@media (max-width: 600px) {
  .agent-item {
    grid-template-columns: auto minmax(0, 1fr);
    padding: 20px;
  }
  .solo .agent-item {
    padding: 24px;
    min-height: 230px;
    background-position:
      center,
      72% center;
    background-image:
      linear-gradient(90deg, #00172fee, #00172faa 44%, #00172f08 75%),
      url('./observatory.webp');
    align-content: space-between;
  }
  .solo .agent-info {
    width: 66%;
    text-shadow: 0 1px 5px #00172f;
  }
  .solo .agent-meta {
    gap: 4px 10px;
    font-size: 13px;
  }
  .open-btn {
    grid-column: 1 / -1;
    width: 100%;
    min-height: 40px;
    margin-top: 0.25rem;
  }
}
@media (max-width: 360px) {
  .agent-header {
    gap: 4px;
  }
  h1 {
    font-size: 20px;
  }
  .solo .agent-item {
    padding: 20px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .skeleton-row,
  .refresh-icon.spinning {
    animation: none;
  }
}
</style>
