<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { isApiError } from '@auriga/shared';
import { ElButton } from 'element-plus';
import { adminApi } from '../admin/api';
import { useAdminI18n } from '../admin/messages';
import RuntimeModuleShell from '../admin/ui/RuntimeModuleShell.vue';

const { t, mergeLocaleMessage } = useAdminI18n();
mergeLocaleMessage('zh-CN', {
  openHeadquarters: '打开总部 DSH',
  headquartersStarting: '总部 DSH 正在启动，稍后可再次打开。',
});
mergeLocaleMessage('en', {
  openHeadquarters: 'Open headquarters DSH',
  headquartersStarting: 'Headquarters DSH is starting. Try again shortly.',
});

const pending = ref(false);
const status = ref('');
const request = new globalThis.AbortController();
onBeforeUnmount(() => request.abort());

function meta(name: string) {
  const tags = document.querySelectorAll(`meta[name="${name}"]`);
  return tags.length === 1 ? (tags[0].getAttribute('content') ?? '') : '';
}

function exchangeTarget(value: string) {
  const portal = new URL(meta('auriga-placement-portal-origin'));
  const target = new URL(value, portal.origin);
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const parent = meta('auriga-instance-parent-domain');
  const pool = target.hostname.split('.')[0];
  const instanceHost =
    parent !== '' &&
    uuid.test(pool) &&
    target.hostname === `${pool}.${parent}` &&
    target.protocol === 'https:' &&
    target.port === portal.port &&
    target.pathname === '/_auriga/placement-ticket';
  const mounted = /^\/i\/([^/]+)\/_auriga\/placement-ticket$/.exec(
    target.pathname,
  );
  const portalMount =
    target.origin === portal.origin && mounted && uuid.test(mounted[1]);
  if (
    !(portalMount || instanceHost) ||
    target.search ||
    target.hash ||
    target.username ||
    target.password
  )
    throw new Error('shared.invalid_entry');
  return target;
}

async function open() {
  if (pending.value) return;
  pending.value = true;
  status.value = '';
  try {
    const issued = await adminApi.openHeadquarters(request.signal);
    request.signal.throwIfAborted();
    if (
      issued.placement.mode !== 'dedicated' ||
      issued.placement.state !== 'ready' ||
      issued.expiresAt <= Date.now() / 1000
    )
      throw new Error('shared.not_ready');
    const target = exchangeTarget(issued.exchangeUrl);
    const response = await globalThis.fetch(target, {
      method: 'POST',
      credentials: 'include',
      redirect: 'manual',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: issued.ticket }),
      signal: request.signal,
    });
    if (response.type !== 'opaqueredirect')
      throw new Error('shared.exchange_failed');
    request.signal.throwIfAborted();
    target.pathname = target.pathname.replace(/_auriga\/placement-ticket$/, '');
    globalThis.location.assign(target.href);
  } catch (error) {
    if (!request.signal.aborted)
      status.value =
        isApiError(error) && error.status === 409
          ? t('headquartersStarting')
          : t('failed');
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <RuntimeModuleShell>
    <section>
      <h2>{{ t('navHeadquarters') }}</h2>
      <ElButton type="primary" :loading="pending" @click="open">
        {{ t('openHeadquarters') }}
      </ElButton>
      <p v-if="status" role="status">{{ status }}</p>
    </section>
  </RuntimeModuleShell>
</template>
