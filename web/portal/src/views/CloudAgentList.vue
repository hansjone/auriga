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
      title: '我的 Agent',
      subtitle: '选择已授权的云端工作区直接进入',
      personal: '个人独享',
      shared: '团队共享',
      enter: '进入',
      empty: '暂时没有可用的 Agent。管理员为你开通访问后，刷新即可查看。',
    },
    en: {
      ...cloudAgentMessages.en,
      title: 'My agents',
      subtitle: 'Open an authorized cloud workspace directly',
      personal: 'Personal',
      shared: 'Team access',
      enter: 'Open',
      empty:
        'No agents have been assigned to you yet. Refresh after your administrator grants access.',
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
      <div class="agent-heading">
        <div class="title-row">
          <h1>{{ t('title') }}</h1>
          <span v-if="!loading && !error && items.length" class="count-pill">{{
            items.length
          }}</span>
        </div>
        <p class="subtitle">{{ t('subtitle') }}</p>
      </div>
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
      <li
        v-for="agent in items"
        :key="agent.instanceId"
        class="agent-item"
        :class="{ unavailable: agent.status !== 'ready' }"
      >
        <div
          class="agent-icon"
          :class="agent.mode === 'shared' ? 'is-shared' : 'is-personal'"
          aria-hidden="true"
        >
          <svg
            v-if="agent.mode === 'shared'"
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
          >
            <circle
              cx="7.5"
              cy="7"
              r="2.5"
              stroke="currentColor"
              stroke-width="1.5"
            />
            <path
              d="M3 15.2c.45-2.1 2.2-3.45 4.5-3.45s4.05 1.35 4.5 3.45"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
            />
            <circle
              cx="13.8"
              cy="7.8"
              r="2"
              stroke="currentColor"
              stroke-width="1.4"
            />
            <path
              d="M13.5 12c1.65.15 2.95 1.25 3.4 2.9"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
            />
          </svg>
          <svg v-else width="18" height="18" viewBox="0 0 20 20" fill="none">
            <rect
              x="3.2"
              y="4"
              width="13.6"
              height="9.6"
              rx="2.2"
              stroke="currentColor"
              stroke-width="1.5"
            />
            <path
              d="M7 16.5h6M10 13.6v2.9"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
            />
          </svg>
        </div>

        <div class="agent-info">
          <strong class="agent-name">{{ agent.name }}</strong>
          <div class="agent-meta">
            <span
              class="mode-badge"
              :class="agent.mode === 'shared' ? 'is-shared' : 'is-personal'"
            >
              {{ t(agent.mode === 'shared' ? 'shared' : 'personal') }}
            </span>
            <span class="status" :class="{ ready: agent.status === 'ready' }">
              {{ t(agent.status) }}
            </span>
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
          <svg
            v-if="!opening.has(agent.instanceId)"
            class="open-arrow"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M3.5 8h9m-3.25-3.25L12.5 8l-3.25 3.25"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </ElButton>

        <p v-if="failures.has(agent.instanceId)" class="row-alert" role="alert">
          {{ t(failures.get(agent.instanceId)!) }}
        </p>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.agent-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1.25rem;
  margin-bottom: 1.75rem;
}
.agent-heading {
  min-width: 0;
}
.title-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
h1 {
  font-size: var(--auriga-font-2xl);
  font-weight: 650;
  letter-spacing: -0.03em;
  line-height: 1.25;
  margin: 0;
  color: var(--auriga-text);
}
.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: var(--auriga-font-xs);
  font-weight: 600;
  color: var(--auriga-accent-line);
  background: rgba(91, 147, 189, 0.14);
  border: 1px solid rgba(91, 147, 189, 0.28);
}
.subtitle {
  margin: 0.35rem 0 0;
  font-size: var(--auriga-font-sm);
  color: var(--auriga-muted);
  line-height: 1.5;
}
.refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 13px;
  border-radius: 9px;
  border: 1px solid var(--auriga-border-strong);
  background: var(--auriga-field-bg);
  color: var(--auriga-text);
  font-size: var(--auriga-font-sm);
  font-weight: 500;
  flex-shrink: 0;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    color 0.16s ease;
}
.refresh-btn:hover:not(:disabled) {
  border-color: var(--auriga-accent-line);
  background: var(--auriga-field-hover);
  color: var(--auriga-text);
}
.refresh-btn:disabled {
  opacity: 0.55;
  background: var(--auriga-field-bg);
  border-color: var(--auriga-border);
  color: var(--auriga-muted);
}
.refresh-icon {
  flex-shrink: 0;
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
  gap: 0.95rem;
}
.agent-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 0.6rem 1.25rem;
  align-items: center;
  padding: 1.15rem 1.35rem;
  border-radius: 14px;
  border: 1px solid var(--portal-row-border, var(--auriga-border));
  background: var(--portal-row-bg, var(--auriga-field-bg));
  transition:
    border-color 0.18s ease,
    background-color 0.18s ease,
    transform 0.18s ease,
    box-shadow 0.18s ease;
}
.agent-item:not(.unavailable):hover {
  border-color: var(--portal-row-border-hover, var(--auriga-border-strong));
  background: var(--portal-row-hover, var(--auriga-field-hover));
  transform: translateY(-1px);
  box-shadow: var(
    --portal-row-shadow-hover,
    0 12px 28px -18px rgba(0, 0, 0, 0.48)
  );
}
.agent-item.unavailable {
  opacity: 0.72;
}

.agent-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 11px;
  flex-shrink: 0;
}
.agent-icon.is-personal {
  color: #6cb0e0;
  background: rgba(47, 110, 157, 0.18);
  border: 1px solid rgba(91, 147, 189, 0.28);
}
.agent-icon.is-shared {
  color: #6fd3bd;
  background: rgba(34, 150, 128, 0.16);
  border: 1px solid rgba(72, 190, 165, 0.28);
}

.agent-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.agent-name {
  overflow-wrap: anywhere;
  font-size: 0.98rem;
  font-weight: 600;
  line-height: 1.35;
  color: var(--auriga-text);
}
.agent-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.55rem 0.85rem;
}
.mode-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--auriga-font-xs);
  font-weight: 500;
  line-height: 1.45;
}
.mode-badge.is-personal {
  color: #8cc5eb;
  background: rgba(47, 110, 157, 0.18);
  border: 1px solid rgba(91, 147, 189, 0.28);
}
.mode-badge.is-shared {
  color: #7cd8c4;
  background: rgba(34, 150, 128, 0.16);
  border: 1px solid rgba(72, 190, 165, 0.28);
}

.status {
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
  font-size: var(--auriga-font-xs);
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
  color: #5cd69a;
}
.status.ready::before {
  background: #34c77b;
  border-color: #34c77b;
  box-shadow: 0 0 0 3px rgba(52, 199, 123, 0.18);
}

:global([data-theme='light']) .agent-icon.is-personal,
:global([data-theme='light']) .mode-badge.is-personal {
  color: #1e5b8a;
  background: rgba(42, 101, 149, 0.1);
  border-color: rgba(42, 101, 149, 0.22);
}
:global([data-theme='light']) .agent-icon.is-shared,
:global([data-theme='light']) .mode-badge.is-shared {
  color: #136b59;
  background: rgba(19, 107, 89, 0.1);
  border-color: rgba(19, 107, 89, 0.22);
}
:global([data-theme='light']) .status.ready {
  color: #157a47;
}
:global([data-theme='light']) .status.ready::before {
  background: #1ea362;
  border-color: #1ea362;
  box-shadow: 0 0 0 3px rgba(30, 163, 98, 0.16);
}

.open-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 84px;
  height: 36px;
  padding: 0 16px;
  border-radius: 10px;
  font-weight: 580;
  border: 1px solid rgba(147, 197, 253, 0.32);
  background: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  color: #f8fbff;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    0 8px 20px -10px rgba(37, 99, 235, 0.65);
  transition:
    filter 0.16s ease,
    box-shadow 0.16s ease,
    transform 0.16s ease;
}
.open-btn:hover:not(:disabled) {
  filter: brightness(1.08);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.28),
    0 10px 24px -10px rgba(59, 130, 246, 0.78);
}
.open-btn:disabled {
  opacity: 0.72;
  background: var(--auriga-field-hover);
  border-color: var(--auriga-border-strong);
  color: var(--auriga-muted);
  box-shadow: none;
}
.open-arrow {
  transition: transform 0.16s ease;
}
.open-btn:hover:not(:disabled) .open-arrow {
  transform: translateX(2px);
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
  .agent-header {
    align-items: center;
  }
  .agent-item {
    grid-template-columns: auto minmax(0, 1fr);
    padding: 0.9rem;
  }
  .open-btn {
    grid-column: 1 / -1;
    width: 100%;
    min-height: 40px;
    margin-top: 0.25rem;
  }
}
</style>
