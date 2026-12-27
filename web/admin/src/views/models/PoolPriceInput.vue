<script setup lang="ts">
import { computed } from 'vue';
import { useRelayI18n } from './relayMessages';
import { formatUsd } from './relayFormat';
import { poolPriceMicros } from './poolPrice';
const props = defineProps<{
  name: 'inputPrice' | 'outputPrice' | 'importInputPrice' | 'importOutputPrice';
  kind: 'priceInput' | 'priceOutput';
  disabled?: boolean;
}>();
const usd = defineModel<string>({ required: true });
const { t } = useRelayI18n();
const amount = computed(() => poolPriceMicros(usd.value));
const invalid = computed(() => usd.value !== '' && amount.value === null);
const hint = computed(() => props.name + '-help');
</script>

<template>
  <label>
    {{ t(kind) }}
    <input
      v-model="usd"
      :name="name"
      type="text"
      inputmode="decimal"
      autocomplete="off"
      spellcheck="false"
      :disabled="disabled"
      required
      :aria-invalid="invalid"
      :aria-describedby="hint"
    />
    <small :id="hint" :class="{ error: invalid }">
      <template v-if="invalid">{{ t('priceInvalid') }}</template>
      <template v-else-if="amount !== null"
        >{{ formatUsd(amount) }} {{ t('priceUsdPerMillion') }}</template
      >
    </small>
  </label>
</template>
