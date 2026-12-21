<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { messages } from './messages';
const { t } = useI18n({ useScope: 'local', messages });
</script>
<template>
  <div class="account-shell">
    <nav class="account-nav" :aria-label="t('title')">
      <div class="account-nav-inner">
        <RouterLink to="/">{{ t('home') }}</RouterLink>
        <RouterLink to="/account/security">{{ t('title') }}</RouterLink>
      </div>
    </nav>
    <RouterView />
  </div>
</template>
<style scoped>
.account-shell {
  width: 100%;
  min-height: 100vh;
}
.account-nav {
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid var(--auriga-border);
  background: var(--auriga-surface);
  backdrop-filter: blur(16px) saturate(135%);
}
.account-nav-inner {
  max-width: 960px;
  margin: 0 auto;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 0.5rem;
  padding: 0.7rem 1.5rem;
  box-sizing: border-box;
}
.account-nav a {
  color: var(--auriga-muted);
  text-decoration: none;
  font-size: 0.875rem;
  font-weight: 500;
  padding: 5px 10px;
  border-radius: 8px;
  transition:
    color 0.16s ease,
    background-color 0.16s ease;
}
.account-nav a:hover {
  color: var(--auriga-text);
  background: var(--auriga-field-hover);
}
.account-nav a.router-link-active {
  color: var(--auriga-text);
  background: var(--auriga-field-hover);
}
</style>
