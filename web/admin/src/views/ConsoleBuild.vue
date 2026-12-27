<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import revision from '../admin/archive-revision.txt?raw';

const { locale } = useI18n({ useScope: 'global' });
const text = computed(() =>
  locale.value === 'en'
    ? {
        title: 'Console in this tab',
        bundle: 'Admin entry bundle',
        revision: 'Console source archive',
        note: 'The archive identifies the starting revision of this page. Service versions are reported separately.',
        check: 'Check for page updates',
        checking: 'Checking the site…',
        same: 'This tab and the site use the same entry bundle.',
        different:
          'The site is serving a different bundle. Your work in this tab will stay open.',
        failed: 'Could not compare page versions. Try again later.',
        open: 'Open the site in a new tab',
      }
    : {
        title: '当前标签页',
        bundle: '管理台入口文件',
        revision: '源码归档提交',
        note: '该提交是本页构建所用源码归档的起点。服务端镜像版本见下方上报。',
        check: '检查页面更新',
        checking: '正在检查站点…',
        same: '当前标签页和站点使用相同的入口文件。',
        different:
          '站点入口文件已变更。可在新标签页查看，当前页不会自动刷新或提交。',
        failed: '暂时无法比对页面版本，请稍后重试。',
        open: '在新标签页打开站点',
      },
);
function entryFile(doc: globalThis.Document) {
  const entries = doc.querySelectorAll('script[type="module"][src]');
  if (entries.length !== 1) return;
  return entries[0]
    ?.getAttribute('src')
    ?.match(/^\/assets\/(index-[a-zA-Z0-9_-]+\.js)$/)?.[1];
}
// The portal also has a Vite module named index-*.js. Check the returned
// application before comparing filenames. Unmarked builds are inconclusive.
function siteEntry(html: string) {
  if (!/<\/html>\s*$/i.test(html)) return;
  const doc = new globalThis.DOMParser().parseFromString(html, 'text/html');
  const markers = doc.querySelectorAll('meta[name="auriga-app"]');
  if (
    doc.doctype?.name !== 'html' ||
    markers.length !== 1 ||
    markers[0]?.getAttribute('content') !== 'admin' ||
    !doc.head.contains(markers[0]) ||
    doc.querySelectorAll('#app').length !== 1 ||
    !doc.body.querySelector('div#app') ||
    doc.querySelector('base[href]')
  )
    return;
  return entryFile(doc);
}
const entry = entryFile(globalThis.document);
// Only "git archive <commit>" expands the marker. A local checkout has no
// trustworthy commit for its edited sources, so never infer one from git HEAD.
const archive = /^(?!0{40}$)[a-f0-9]{40}$/.test(revision.trim())
  ? revision.trim()
  : undefined;
const state = ref<'idle' | 'checking' | 'same' | 'different' | 'failed'>(
  'idle',
);
let current: globalThis.AbortController | undefined;
let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
onBeforeUnmount(() => {
  globalThis.clearTimeout(timer);
  current?.abort();
  current = undefined;
});

async function compare() {
  if (!entry || current) return;
  const controller = new globalThis.AbortController();
  current = controller;
  const { signal } = controller;
  state.value = 'checking';
  timer = globalThis.setTimeout(() => {
    if (current !== controller) return;
    current = undefined;
    state.value = 'failed';
    controller.abort();
  }, 12000);
  try {
    const response = await globalThis.fetch('/', {
      cache: 'no-store',
      mode: 'same-origin',
      redirect: 'error',
      signal,
    });
    if (
      response.status !== 200 ||
      response.headers.has('content-range') ||
      !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '')
    )
      throw new Error('No console document');
    const html = await response.text();
    if (signal.aborted) return;
    // Only compare inert module filenames. No server-supplied URL becomes a link.
    const latest = siteEntry(html);
    state.value = !latest ? 'failed' : latest === entry ? 'same' : 'different';
  } catch {
    if (!signal.aborted) state.value = 'failed';
  } finally {
    if (current === controller) {
      globalThis.clearTimeout(timer);
      current = undefined;
    }
  }
}
</script>
<template>
  <section v-if="entry || archive" class="details console-build">
    <div class="head">
      <h2>{{ text.title }}</h2>
      <ElButton v-if="entry" :loading="state === 'checking'" @click="compare">{{
        text.check
      }}</ElButton>
    </div>
    <dl>
      <template v-if="entry"
        ><dt>{{ text.bundle }}</dt>
        <dd>
          <code>{{ entry }}</code>
        </dd></template
      >
      <template v-if="archive"
        ><dt>{{ text.revision }}</dt>
        <dd><AdminCopyableId :value="archive" /></dd
      ></template>
    </dl>
    <p v-if="archive" class="muted">{{ text.note }}</p>
    <p
      v-if="state !== 'idle'"
      role="status"
      :class="{ error: state === 'failed' }"
    >
      {{ text[state] }}
      <a
        v-if="state === 'different'"
        href="/about"
        target="_blank"
        rel="noopener noreferrer"
        >{{ text.open }}</a
      >
    </p>
  </section>
</template>
<style scoped>
.console-build {
  overflow-wrap: anywhere;
}
.console-build :deep(.admin-copyable-id code) {
  white-space: normal;
  overflow-wrap: anywhere;
  text-overflow: clip;
}
.console-build :deep(.admin-copyable-id__btn) {
  flex-shrink: 0;
}
.console-build .head {
  margin-bottom: 0.65rem;
  gap: 0.5rem;
}
.console-build dt,
.console-build dd {
  min-width: 0;
}
@media (max-width: 660px) {
  .management .console-build dl {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.5rem;
  }
  .console-build .head {
    flex-direction: column;
  }
  .console-build dd {
    margin-bottom: 0.5rem;
  }
}
.console-build a {
  color: inherit;
  text-underline-offset: 3px;
}
</style>
