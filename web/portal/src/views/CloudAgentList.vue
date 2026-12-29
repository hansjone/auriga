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
      empty: '暂时没有可用的工作台。管理员为你开通访问后，刷新即可查看。',
    },
    en: {
      ...cloudAgentMessages.en,
      title: 'Cloud workspaces',
      personal: 'Personal',
      shared: 'Team access',
      enter: 'Open workspace',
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
  <section class="agent-section" :aria-label="t('title')" :aria-busy="loading">
    <div class="workspace-content">
      <div v-if="loading" class="state-loading">
        <p class="loading-caption" role="status">{{ t('loading') }}</p>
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
            class="agent-icon"
            :class="agent.mode === 'shared' ? 'is-shared' : 'is-personal'"
            aria-hidden="true"
          >
            <svg
              width="30"
              height="30"
              viewBox="0 0 32 32"
              fill="none"
              stroke="currentColor"
              stroke-width="1.75"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path
                d="M22 24h2a5.6 5.6 0 0 0 .4-11.2A9 9 0 0 0 7 12a6.1 6.1 0 0 0 1 12h2"
              />
              <path
                fill="currentColor"
                stroke="none"
                d="M16 12.5c.9 5.3 2.2 6.6 7.5 7.5-5.3.9-6.6 2.2-7.5 7.5-.9-5.3-2.2-6.6-7.5-7.5 5.3-.9 6.6-2.2 7.5-7.5Z"
              />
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
            :disabled="
              agent.status !== 'ready' || opening.has(agent.instanceId)
            "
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

          <p
            v-if="failures.has(agent.instanceId)"
            class="row-alert"
            role="alert"
          >
            {{ t(failures.get(agent.instanceId)!) }}
          </p>
        </li>
      </ul>
      <div class="workspace-tools">
        <slot />
        <ElButton
          class="refresh-btn"
          data-refresh-agents
          :aria-label="t(error ? 'retry' : 'refresh')"
          :title="t(error ? 'retry' : 'refresh')"
          :disabled="loading"
          @click="refresh"
        >
          <svg
            class="refresh-icon"
            :class="{ spinning: loading }"
            width="17"
            height="17"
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
          <span v-if="error">{{ t('retry') }}</span>
        </ElButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.agent-section {
  display: grid;
  grid-template-rows: 0.7fr auto 1fr;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}
.workspace-content {
  position: relative;
  grid-row: 2;
}
.workspace-tools {
  --tool-gap: 16px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  column-gap: 12px;
}
.workspace-tools :slotted(*),
.workspace-tools .refresh-btn {
  margin-top: var(--tool-gap);
}
.refresh-btn,
.refresh-btn:disabled {
  padding: 0;
  width: 40px;
  height: 40px;
  border: 1px solid #c4e7ff30;
  border-radius: 9px;
  background: #071e36c9;
  color: #d3e7f6;
}
.agent-section:has(.solo, .state-empty, .state-loading) .refresh-btn {
  --refresh-focus: var(--portal-link);
  position: absolute;
  top: 16px;
  right: 16px;
  margin-top: 0;
  border: none;
  color: var(--auriga-muted);
  background: transparent;
}
.agent-section:has(.state-error) .refresh-btn {
  width: auto;
  padding-inline: 16px;
}
.refresh-btn:hover:not(:disabled) {
  background: #1d4263;
}
.agent-section:has(.solo, .state-empty, .state-loading)
  .refresh-btn:hover:not(:disabled) {
  background: rgb(138 190 225 / 18%);
}
.refresh-icon + span {
  margin-left: 8px;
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
  min-height: 182px;
  display: grid;
  place-items: center;
  border-radius: 18px;
  border: 1px solid var(--portal-row-border);
  background: linear-gradient(
    90deg,
    var(--portal-row-bg),
    var(--auriga-surface),
    var(--portal-row-bg)
  );
  background-size: 200% 100%;
  animation: shimmer 1.4s ease-in-out infinite;
}
.loading-caption {
  margin: 0;
  font-size: var(--auriga-font-sm);
  color: var(--auriga-text);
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
  background: var(--portal-row-bg);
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
  text-wrap: balance;
  max-width: 28rem;
  font-size: var(--auriga-font-md);
  color: var(--auriga-muted);
  line-height: 1.6;
}

.agent-list,
.state-empty {
  background: var(--portal-row-bg);
  border: 1px solid var(--portal-row-border);
  border-radius: 18px;
  backdrop-filter: blur(20px);
  box-shadow:
    0 14px 45px #00112733,
    inset 0 1px 0 #ffffff0a;
}
.agent-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.agent-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 14px;
  align-items: center;
  padding: 20px;
}
.agent-item + .agent-item {
  border-top: 1px solid var(--portal-row-border);
}
.agent-icon {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: 14px;
}
.agent-icon.is-personal {
  color: var(--portal-personal);
  background: rgb(103 173 246 / 14%);
  border: 1px solid rgb(103 173 246 / 26%);
}
.agent-icon.is-shared {
  color: var(--portal-ready);
  background: rgb(67 208 188 / 13%);
  border: 1px solid rgb(67 208 188 / 24%);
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
  gap: 5px 14px;
  color: var(--auriga-muted);
  font-size: 13px;
}
.access-mode {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 500;
  color: var(--auriga-muted);
}
.status::before {
  content: '';
  width: 7px;
  height: 7px;
  box-sizing: border-box;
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
  padding: 0 16px;
  border-radius: 10px;
  border: none;
  background: var(--portal-action);
  color: var(--portal-action-text);
  font-size: 15px;
  font-weight: 600;
}
.open-btn svg {
  margin-left: 9px;
}
/* Preserve the space of the launch icon on both sides when disabled. */
.agent-list:not(.solo) .open-btn:disabled {
  padding-inline: 29px;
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
.open-btn:focus-visible {
  outline: 2px solid var(--portal-link);
  outline-offset: 4px;
}
.refresh-btn:focus-visible {
  outline: 2px solid var(--refresh-focus, #9af8ea);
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
  grid-template-columns: auto minmax(0, 1fr);
  gap: 24px 16px;
  padding: 26px;
}
.solo .agent-icon {
  width: 54px;
  height: 54px;
  border-radius: 16px;
}
.solo .agent-info {
  gap: 7px;
  padding-right: 36px;
}
.solo .agent-name {
  font-size: 22px;
}
.solo .agent-meta {
  font-size: 14px;
  gap: 4px 16px;
}
.solo .open-btn {
  grid-column: 1 / -1;
  width: 100%;
  height: 46px;
  font-size: 16px;
}
@media (max-width: 760px) {
  .agent-item {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .open-btn {
    grid-column: 1 / -1;
    width: 100%;
  }
}
@media (max-width: 600px), (max-height: 520px) {
  .agent-section:has(.solo, .state-empty, .state-loading) .refresh-btn {
    top: 8px;
    right: 8px;
  }
  .state-loading {
    min-height: 150px;
  }
  .agent-item,
  .solo .agent-item {
    padding: 18px;
    gap: 16px 12px;
  }
  .solo .agent-name {
    font-size: 19px;
  }
  .solo .agent-meta {
    gap: 4px 10px;
    font-size: 13px;
  }
  .agent-icon,
  .solo .agent-icon {
    width: 44px;
    height: 44px;
    border-radius: 12px;
  }
  .workspace-tools {
    --tool-gap: 12px;
  }
}
@media (max-width: 355px) {
  .workspace-tools {
    column-gap: 6px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .state-loading,
  .refresh-icon.spinning {
    animation: none;
  }
}
</style>
