<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { termLabel, type Category } from '../../admin/resourceTaxonomy';
import { taxonomyMessages } from '../../admin/resourceTaxonomyMessages';

const props = defineProps<{ categories: Category[] }>();
const ids = defineModel<string[]>({ required: true });
const { t, locale } = useI18n({
  useScope: 'local',
  messages: taxonomyMessages,
});
const options = computed(() => props.categories.filter((item) => item.enabled));
const primary = computed({
  get: () => ids.value[0] ?? '',
  set: (id: string) => {
    ids.value = [
      id,
      ...(ids.value[1] && ids.value[1] !== id ? [ids.value[1]] : []),
    ];
  },
});
const secondary = computed({
  get: () => ids.value[1] ?? '',
  set: (id: string) => {
    ids.value = id ? [primary.value, id] : [primary.value];
  },
});
</script>
<template>
  <p v-if="!options.length" role="alert">{{ t('noOptions') }}</p>
  <label
    >{{ t('primary') }}
    <select v-model="primary" required data-testid="primary-category">
      <option value="" disabled>{{ t('pickPrimary') }}</option>
      <option v-for="c in options" :key="c.id" :value="c.id">
        {{ c.icon }} {{ termLabel(c, locale) }}
      </option>
    </select>
  </label>
  <label
    >{{ t('secondary') }}
    <select
      v-model="secondary"
      :disabled="!primary"
      data-testid="secondary-category"
    >
      <option value="">{{ t('noSecondary') }}</option>
      <option
        v-for="c in options.filter((item) => item.id !== primary)"
        :key="c.id"
        :value="c.id"
      >
        {{ c.icon }} {{ termLabel(c, locale) }}
      </option>
    </select>
  </label>
</template>
