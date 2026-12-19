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
      personal: '个人独享',
      shared: '团队共享',
      enter: '进入',
      empty: '暂时没有可用的 Agent。管理员为你开通访问后，刷新即可查看。',
    },
    en: {
      ...cloudAgentMessages.en,
      title: 'My agents',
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
  <section :aria-busy="loading">
    <header>
      <h1>{{ t('title') }}</h1>
      <ElButton data-refresh-agents :disabled="loading" @click="refresh">{{
        t(error ? 'retry' : 'refresh')
      }}</ElButton>
    </header>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <p v-else-if="error" role="alert">{{ t(error) }}</p>
    <p v-else-if="!items.length" role="status">{{ t('empty') }}</p>
    <ul v-else>
      <li v-for="agent in items" :key="agent.instanceId">
        <strong>{{ agent.name }}</strong>
        <span>{{ t(agent.mode === 'shared' ? 'shared' : 'personal') }}</span>
        <span class="status" :class="{ ready: agent.status === 'ready' }">{{
          t(agent.status)
        }}</span>
        <ElButton
          data-open-agent
          type="primary"
          :aria-label="t('enter') + ' ' + agent.name"
          :disabled="agent.status !== 'ready' || opening.has(agent.instanceId)"
          @click="open(agent)"
        >
          {{ t(opening.has(agent.instanceId) ? 'opening' : 'enter') }}
        </ElButton>
        <p v-if="failures.has(agent.instanceId)" role="alert">
          {{ t(failures.get(agent.instanceId)!) }}
        </p>
      </li>
    </ul>
  </section>
</template>

<style scoped>
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  margin-bottom: 1rem;
}
h1 {
  font-size: var(--auriga-font-2xl);
  font-weight: 600;
  margin: 0;
}
ul {
  padding: 0;
  margin: 0;
}
li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 7rem auto;
  gap: 0.4rem 1.5rem;
  align-items: center;
  padding-block: 1rem;
  border-top: 1px solid var(--auriga-border);
}
strong {
  overflow-wrap: anywhere;
  font-size: 1rem;
  font-weight: 600;
}
span,
p {
  font-size: var(--auriga-font-md);
  color: var(--auriga-muted);
}
.status {
  display: flex;
  align-items: center;
  gap: 0.45rem;
}
.status::before {
  content: '';
  width: 6px;
  height: 6px;
  border: 1px solid currentColor;
  border-radius: 50%;
}
.ready {
  color: var(--auriga-text);
}
.ready::before {
  background: var(--auriga-accent-line);
  border-color: var(--auriga-accent-line);
}
[role='alert'] {
  color: var(--auriga-danger);
  grid-column: 1 / -1;
  margin: 0.25rem 0;
}
@media (max-width: 600px) {
  li {
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 0.35rem 0.65rem;
  }
  strong {
    grid-column: 1 / 3;
  }
  [data-open-agent] {
    grid-column: 3;
    grid-row: 1 / 3;
    min-height: 40px;
  }
  span {
    font-size: var(--auriga-font-xs);
  }
}
</style>
