<script setup lang="ts">
/* global Event, HTMLInputElement */
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElSelect, ElOption, ElButton } from 'element-plus';
import {
  resourceCatalogApi as api,
  type CatalogPackage,
  type CatalogVersion,
} from '../resourceCatalogApi';
import type { CatalogKind } from '../resourceCatalogUpload';
import { catalogMessages } from '../resourceCatalogMessages';

const props = withDefaults(
  defineProps<{
    kind: CatalogKind;
    packageId: string;
    versionId: string;
    disabled?: boolean;
    /** Prefer published versions when true. */
    publishedOnly?: boolean;
    /** Side-by-side resource + version on wide screens. */
    dual?: boolean;
    /** Hide built-in advanced toggle when parent folds IDs elsewhere. */
    showAdvancedToggle?: boolean;
    /** Force ID inputs (e.g. parent advanced section open). */
    forceAdvanced?: boolean;
  }>(),
  {
    dual: false,
    showAdvancedToggle: true,
    forceAdvanced: false,
  },
);

const emit = defineEmits<{
  'update:packageId': [value: string];
  'update:versionId': [value: string];
}>();

const { t } = useI18n({ useScope: 'local', messages: catalogMessages });
const packages = shallowRef<CatalogPackage[]>([]);
const versions = shallowRef<CatalogVersion[]>([]);
const loadingPackages = ref(false);
const loadingVersions = ref(false);
const error = ref('');
const advanced = ref(false);
let alive = true;
let packEpoch = 0;
let versionEpoch = 0;

const showingAdvanced = () => props.forceAdvanced || advanced.value;

async function loadPackages() {
  const e = ++packEpoch;
  loadingPackages.value = true;
  error.value = '';
  try {
    const page = await api.packages(undefined, props.kind, 50);
    if (!alive || e !== packEpoch) return;
    packages.value = page.items.filter((p) => p.kind === props.kind);
  } catch {
    if (alive && e === packEpoch) {
      error.value = t('pickerLoadFailed');
      advanced.value = true;
    }
  } finally {
    if (alive && e === packEpoch) loadingPackages.value = false;
  }
}

async function loadVersions(packageId: string) {
  const e = ++versionEpoch;
  versions.value = [];
  if (!packageId.trim()) return;
  loadingVersions.value = true;
  try {
    const page = await api.versions(packageId, undefined, 50);
    if (!alive || e !== versionEpoch) return;
    let items = page.items.filter((v) => v.kind === props.kind);
    if (props.publishedOnly)
      items = items.filter((v) => v.state === 'published');
    versions.value = items;
  } catch {
    if (alive && e === versionEpoch) {
      error.value = t('pickerLoadFailed');
      advanced.value = true;
    }
  } finally {
    if (alive && e === versionEpoch) loadingVersions.value = false;
  }
}

watch(
  () => props.packageId,
  (id) => {
    void loadVersions(id);
  },
);

watch(
  () => props.forceAdvanced,
  (v) => {
    if (v) advanced.value = true;
  },
);

onMounted(() => {
  void loadPackages();
  if (props.packageId) void loadVersions(props.packageId);
});

onBeforeUnmount(() => {
  alive = false;
  ++packEpoch;
  ++versionEpoch;
});

function onPackageSelect(
  value: string | number | boolean | object | undefined,
) {
  emit('update:packageId', value == null ? '' : String(value));
  emit('update:versionId', '');
}
function onVersionSelect(
  value: string | number | boolean | object | undefined,
) {
  emit('update:versionId', value == null ? '' : String(value));
}
function onPackageInput(event: Event) {
  emit('update:packageId', (event.target as HTMLInputElement).value);
}
function onVersionInput(event: Event) {
  emit('update:versionId', (event.target as HTMLInputElement).value);
}
</script>

<template>
  <div
    class="resource-picker"
    :class="{ 'resource-picker--dual': dual }"
    data-testid="resource-picker"
  >
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="!showingAdvanced()">
      <label>
        {{ t('name') }}
        <ElSelect
          :model-value="packageId || undefined"
          filterable
          clearable
          :placeholder="t('selectResource')"
          :disabled="disabled || loadingPackages"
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
          :model-value="versionId || undefined"
          filterable
          clearable
          :placeholder="t('selectVersion')"
          :disabled="disabled || loadingVersions || !packageId"
          data-testid="assignment-version-select"
          style="width: 100%"
          @update:model-value="onVersionSelect"
        >
          <ElOption
            v-for="v in versions"
            :key="v.id"
            :label="`v${v.version} · ${t(v.state)}`"
            :value="v.id"
          />
        </ElSelect>
      </label>
    </template>
    <template v-else>
      <label
        >{{ t('packageId')
        }}<input
          data-testid="assignment-package"
          :value="packageId"
          :disabled="disabled"
          required
          @input="onPackageInput"
      /></label>
      <label
        >{{ t('versionId')
        }}<input
          data-testid="assignment-version"
          :value="versionId"
          :disabled="disabled"
          required
          @input="onVersionInput"
      /></label>
    </template>
    <ElButton
      v-if="showAdvancedToggle"
      text
      type="primary"
      class="resource-picker__advanced"
      :disabled="disabled"
      @click="advanced = !advanced"
    >
      {{ advanced ? t('pickerUseCatalog') : t('compareAdvanced') }}
    </ElButton>
  </div>
</template>

<style scoped>
.resource-picker {
  display: grid;
  gap: 12px;
}
.resource-picker--dual {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
}
.resource-picker--dual .resource-picker__advanced,
.resource-picker--dual > p[role='alert'] {
  grid-column: 1 / -1;
}
.resource-picker label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
}
.resource-picker input {
  min-height: 32px;
  padding: 6px 10px;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  background: var(--auriga-surface);
  color: var(--auriga-text);
}
@media (max-width: 640px) {
  .resource-picker--dual {
    grid-template-columns: 1fr;
  }
}
</style>
