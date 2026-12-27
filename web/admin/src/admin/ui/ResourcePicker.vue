<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElSelect, ElOption, ElButton } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { collectPages } from '../catalogPages';
import {
  resourceCatalogApi as api,
  type CatalogPackage,
  type CatalogVersion,
} from '../resourceCatalogApi';
import type { CatalogKind } from '../resourceCatalogUpload';
import { catalogMessages } from '../resourceCatalogMessages';
import DistributionHint from './DistributionHint.vue';

const props = defineProps<{
  kind: CatalogKind;
  tenantId: string;
  permissions?: readonly string[];
  packageId: string;
  versionId: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  'update:packageId': [value: string];
  'update:versionId': [value: string];
}>();
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });
const packages = shallowRef<CatalogPackage[]>([]);
const versions = shallowRef<CatalogVersion[]>([]);
const loadingPackages = ref(false);
const loadingVersions = ref(false);
const packageError = ref('');
const versionError = ref('');
const current = computed(() =>
  packages.value.find((p) => p.id === props.packageId.trim()),
);
const version = computed(() =>
  versions.value.find((v) => v.id === props.versionId.trim()),
);
let packageRequest: globalThis.AbortController | undefined;
let versionRequest: globalThis.AbortController | undefined;

function stopVersions() {
  versionRequest?.abort();
  loadingVersions.value = false;
  versionError.value = '';
  versions.value = [];
}
function errorKey(e: unknown, fallback: string) {
  return isApiError(e) && (e.status === 401 || e.status === 403)
    ? 'pickerDenied'
    : fallback;
}
async function loadPackages() {
  packageRequest?.abort();
  stopVersions();
  packages.value = [];
  packageError.value = '';
  const { kind, tenantId } = props;
  if (!tenantId) {
    loadingPackages.value = false;
    packageError.value = 'pickerDenied';
    return;
  }
  packageRequest = new globalThis.AbortController();
  const { signal } = packageRequest;
  loadingPackages.value = true;
  try {
    const items = await collectPages(
      (cursor) => api.packages(cursor, kind, 50),
      signal,
    );
    if (signal.aborted) return;
    const available = items.filter(
      (p) =>
        p.kind === kind && p.tenantId === tenantId && p.enabled && !p.archived,
    );
    packages.value = [...new Map(available.map((p) => [p.id, p])).values()];
  } catch (e) {
    if (!signal.aborted) packageError.value = errorKey(e, 'pickerLoadFailed');
  } finally {
    if (!signal.aborted) loadingPackages.value = false;
  }
}

async function loadVersions() {
  stopVersions();
  const pack = current.value;
  if (!pack) return;
  versionRequest = new globalThis.AbortController();
  const { signal } = versionRequest;
  loadingVersions.value = true;
  try {
    const items = await collectPages(
      (cursor) => api.versions(pack.id, cursor, 50),
      signal,
    );
    if (signal.aborted || current.value?.id !== pack.id) return;
    const available = items.filter(
      (v) =>
        v.packageId === pack.id &&
        v.kind === pack.kind &&
        v.state === 'published' &&
        !v.filesRetired,
    );
    versions.value = [...new Map(available.map((v) => [v.id, v])).values()];
  } catch (e) {
    if (!signal.aborted)
      versionError.value = errorKey(e, 'pickerVersionsFailed');
  } finally {
    if (!signal.aborted) loadingVersions.value = false;
  }
}

// Advanced ID edits must not send partial IDs to the version endpoint.
watch(current, () => void loadVersions(), { flush: 'sync' });
watch([() => props.kind, () => props.tenantId], () => void loadPackages(), {
  immediate: true,
});
onBeforeUnmount(() => {
  packageRequest?.abort();
  versionRequest?.abort();
});
function onPackageSelect(value: unknown) {
  emit('update:packageId', typeof value === 'string' ? value : '');
  emit('update:versionId', '');
}
function onVersionSelect(value: unknown) {
  emit('update:versionId', typeof value === 'string' ? value : '');
}
</script>

<template>
  <div class="resource-picker" data-testid="resource-picker">
    <p v-if="loadingPackages" role="status">{{ t('loading') }}</p>
    <p v-else-if="packageError" role="alert">
      {{ t(packageError) }}
      <ElButton
        native-type="button"
        size="small"
        :disabled="disabled"
        @click="loadPackages"
        >{{ t('retryAction') }}</ElButton
      >
    </p>
    <DistributionHint
      v-else-if="!packages.length && !packageId.trim()"
      :kind="kind"
      :permissions="permissions"
      :disabled="disabled"
      @refresh="loadPackages"
    />
    <template v-else-if="packages.length">
      <label>
        {{ t('name') }}
        <ElSelect
          :model-value="current?.id"
          filterable
          clearable
          :placeholder="t('selectResource')"
          :disabled="disabled"
          data-testid="assignment-package-select"
          style="width: 100%"
          @update:model-value="onPackageSelect"
        >
          <ElOption
            v-for="p in packages"
            :key="p.id"
            :label="p.name"
            :value="p.id"
          />
        </ElSelect>
      </label>
      <label>
        {{ t('version') }}
        <ElSelect
          :model-value="version?.id"
          filterable
          clearable
          :placeholder="t(loadingVersions ? 'loading' : 'selectVersion')"
          :disabled="disabled || loadingVersions || !versions.length"
          data-testid="assignment-version-select"
          style="width: 100%"
          @update:model-value="onVersionSelect"
        >
          <ElOption
            v-for="v in versions"
            :key="v.id"
            :label="'v' + v.version + ' · ' + t(v.state)"
            :value="v.id"
          />
        </ElSelect>
      </label>
      <p v-if="versionError" role="alert">
        {{ t(versionError) }}
        <ElButton
          native-type="button"
          size="small"
          :disabled="disabled"
          @click="loadVersions"
          >{{ t('retryAction') }}</ElButton
        >
      </p>
      <DistributionHint
        v-else-if="
          current && !loadingVersions && !versions.length && !versionId.trim()
        "
        :kind="kind"
        :permissions="permissions"
        versions
        :disabled="disabled"
        @refresh="loadVersions"
      />
    </template>
    <p
      v-if="
        !loadingPackages &&
        !loadingVersions &&
        ((packageId.trim() && !current) || (versionId.trim() && !version))
      "
      class="resource-picker__manual"
    >
      {{ t('pickerManual') }}
    </p>
  </div>
</template>

<style scoped>
.resource-picker {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 12px;
}
.resource-picker > p {
  grid-column: 1/-1;
  margin: 0;
  font-size: var(--admin-font-sm, 14px);
  line-height: 1.55;
}
.resource-picker [role='alert'] {
  color: var(--auriga-danger);
}
.resource-picker__manual {
  color: var(--auriga-muted);
}
.resource-picker label {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
}
@media (max-width: 640px) {
  .resource-picker {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
