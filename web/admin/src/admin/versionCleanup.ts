import {
  computed,
  onScopeDispose,
  reactive,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { isApiError } from '@auriga/shared';
import type { components } from '../../../shared/src/generated/resource';
import { browserUuid } from './browserUuid';
import { apiClient } from '../api';
import { requestStepUp, withStepUp } from './stepUp';

type Preview = components['schemas']['ResourceCleanupPreview'];
type Item = components['schemas']['ResourceCleanupItem'];
interface Entry {
  id: string;
  label: string;
  devices?: number;
  keep?: boolean;
}
export function fileSize(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${Number(bytes.toFixed(2))} ${units[i]}`;
}

// Files can be shared across versions and even across packages. Count a digest
// once, and only once all its remaining references are in this selection.
function estimate(items: Item[]) {
  const files = new Map<string, { remaining: number; size: number }>();
  for (const item of items)
    for (const file of item.files) {
      const value = files.get(file.digest) ?? {
        remaining: file.references,
        size: file.sizeBytes,
      };
      value.remaining--;
      files.set(file.digest, value);
    }
  let total = 0;
  for (const file of files.values())
    if (file.remaining === 0) total += file.size;
  return total;
}

export function useVersionCleanup(
  path: () => string,
  source: () => unknown,
  entries: (lookup: Map<string, Item>) => Entry[],
  disabled: () => boolean,
  updated: () => void,
) {
  const preview = shallowRef<Preview>();
  const rows = computed(() => {
    const lookup = new Map(preview.value?.items.map((i) => [i.id, i]));
    const result = new Map<string, Item & Entry>();
    for (const entry of entries(lookup)) {
      const item = lookup.get(entry.id);
      if (item) result.set(item.id, { ...item, ...entry });
    }
    return result;
  });
  const selected = ref<string[]>([]);
  const intent = ref<string[]>([]);
  const accepted = ref(false);
  const onlyAvailable = ref(false);
  const showCleaned = ref(false);
  const working = ref(false);
  const message = ref('');
  const failure = shallowRef<unknown>();
  const locked = computed(() => disabled() || working.value);
  const hasCleaned = computed(() =>
    Array.from(rows.value.values()).some((item) => item.status === 'cleaned'),
  );
  const eligible = (id: string) =>
    ['available', 'failed'].includes(rows.value.get(id)?.status ?? '');
  const removed = (id: string) =>
    ['cleaned', 'pending', 'failed'].includes(rows.value.get(id)?.status ?? '');
  const visible = (id: string) =>
    !preview.value ||
    (onlyAvailable.value
      ? eligible(id)
      : showCleaned.value || rows.value.get(id)?.status !== 'cleaned');
  const reviewing = computed(() =>
    intent.value.flatMap((id) => rows.value.get(id) ?? []),
  );
  const reclaim = computed(() => estimate(reviewing.value));
  function review(ids: string[]) {
    if (locked.value || !ids.length || ids.length > 100 || !ids.every(eligible))
      return;
    accepted.value = false;
    intent.value = ids.slice();
  }
  let request: AbortController | undefined;
  onScopeDispose(() => request?.abort());
  function begin() {
    request?.abort();
    request = new AbortController();
    working.value = true;
    message.value = '';
    failure.value = undefined;
    return request.signal;
  }
  function reset() {
    selected.value = [];
    intent.value = [];
    accepted.value = false;
  }
  async function refresh() {
    const signal = begin();
    reset();
    preview.value = undefined;
    try {
      if (!path()) return;
      const result = await apiClient.get<Preview>(path(), {
        cache: 'no-store',
        signal,
      });
      if (!result?.token || !Array.isArray(result.items)) throw new Error();
      if (!signal.aborted) preview.value = result;
    } catch (e) {
      if (!signal.aborted) {
        failure.value = e;
        message.value = 'unavailable';
      }
    } finally {
      if (!signal.aborted) working.value = false;
    }
  }
  watch(
    [path, source],
    ([current], [previous]) => {
      if (current !== previous) showCleaned.value = onlyAvailable.value = false;
      const notice =
        current === previous && ['partial', 'submitted'].includes(message.value)
          ? message.value
          : '';
      void refresh();
      message.value = notice;
    },
    { immediate: true },
  );
  async function submit() {
    const ids = intent.value;
    if (
      !preview.value ||
      !accepted.value ||
      locked.value ||
      !ids.length ||
      !ids.every(eligible)
    )
      return;
    const signal = begin();
    try {
      const token = preview.value.token;
      const headers = path().includes('/catalog/')
        ? { 'Idempotency-Key': browserUuid(), 'If-Match': '"' + token + '"' }
        : undefined;
      const result = await withStepUp(apiClient, requestStepUp).post<Preview>(
        path(),
        { ids, token },
        { signal, headers },
      );
      if (signal.aborted) return;
      preview.value = result;
      reset();
      message.value = result.items.some(
        (item) => ids.includes(item.id) && item.status === 'failed',
      )
        ? 'partial'
        : 'submitted';
      updated();
    } catch (e) {
      if (signal.aborted) return;
      preview.value = undefined;
      reset();
      failure.value = e;
      message.value =
        isApiError(e) && [409, 412].includes(e.status)
          ? 'conflict'
          : 'unconfirmed';
    } finally {
      if (!signal.aborted) working.value = false;
    }
  }
  return reactive({
    preview,
    rows,
    selected,
    accepted,
    onlyAvailable,
    showCleaned,
    locked,
    message,
    failure,
    hasCleaned,
    eligible,
    removed,
    visible,
    review,
    reviewing,
    reclaim,
    reset,
    refresh,
    submit,
  });
}
export type VersionCleanup = ReturnType<typeof useVersionCleanup>;
