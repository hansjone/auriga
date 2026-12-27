<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { useEntry } from '../adminEntry';
import { catalogMessages } from '../resourceCatalogMessages';
import type { CatalogKind } from '../resourceCatalogUpload';

const props = defineProps<{
  kind: CatalogKind;
  permissions?: readonly string[];
  versions?: boolean;
  disabled?: boolean;
}>();
defineEmits<{ refresh: [] }>();
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });
const entry = useEntry();
const target = computed(() => {
  const plugin = props.kind === 'plugin';
  const directory = plugin ? '/resources/plugins' : '/resources/skills';
  const published = directory + '/published';
  if (
    props.versions &&
    props.permissions?.includes('resource.versions.publish') &&
    entry.value(published) === published
  )
    return { path: published, label: t('pickerGoPublished') };
  if (
    props.permissions?.includes('resource.packages.read') &&
    entry.value(directory) === directory
  )
    return {
      path: directory,
      label: t(plugin ? 'pickerGoPlugins' : 'pickerGoSkills'),
    };
  return undefined;
});
</script>

<template>
  <div class="distribution-hint" data-testid="distribution-hint">
    <p role="status">
      {{
        t(
          versions
            ? 'pickerEmptyVersion'
            : kind === 'plugin'
              ? 'pickerEmptyPlugin'
              : 'pickerEmptySkill',
        )
      }}
      {{ t(target ? 'pickerAfter' : 'pickerContact') }}
    </p>
    <div class="distribution-hint__actions">
      <a
        v-if="target && !disabled"
        :href="target.path"
        target="_blank"
        rel="noopener noreferrer"
        :aria-label="target.label + ' · ' + t('pickerTab')"
        >{{ target.label }} <span aria-hidden="true">↗</span></a
      >
      <ElButton
        native-type="button"
        size="small"
        :disabled="disabled"
        @click="$emit('refresh')"
        >{{ t('refresh') }}</ElButton
      >
    </div>
  </div>
</template>

<style scoped>
.distribution-hint {
  grid-column: 1 / -1;
  padding: 12px 14px;
  font-size: var(--admin-font-sm, 14px);
  line-height: 1.55;
  background: var(--auriga-field-bg);
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.distribution-hint p {
  margin: 0;
  color: var(--auriga-text);
}
.distribution-hint__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-top: 8px;
}
.distribution-hint a {
  color: var(--auriga-accent);
  font-weight: 500;
  text-underline-offset: 3px;
}
</style>
