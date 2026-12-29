<script setup lang="ts">
// Path data is synced by assets/brand/generate.mjs.
const brandPath = {
  transform: 'translate(8.112 47.48) scale(1.036)',
  d: 'M2 69C42 76 60 50 96 34Q70 34 48 45C74 17 110 7 147 19L142 0C157 5 167 16 171 28L209 62C214 66.474 215 71 211 77L203 89C200 93.5 196.5 94.925 192 92C172 79 166 85 151 76C128 88 115 114 114 140H42C65 103 106 73 163 55C115 55 87 96 48 94C26 92.872 11 80 2 69Z',
};
const smallBrandPath = {
  transform: 'translate(5.952 45.08) scale(1.056)',
  d: 'M2 66C39 75 64 50 95 34Q72 34 49 42C77 15 115 9 148 19L140 -3C158 2 170 15 174 27L210 61Q218 69 212 78L203 92Q198 99 190 94Q174 84 151 79C129 93 118 118 117 142H48C75 103 112 75 160 52C116 54 83 94 46 91Q20 89 2 66Z',
};
withDefaults(defineProps<{ size?: number }>(), { size: 28 });
</script>
<template>
  <svg
    class="auriga-mark"
    :width="size"
    :height="size"
    viewBox="0 0 240 240"
    aria-hidden="true"
    focusable="false"
  >
    <path
      v-bind="size <= 24 ? smallBrandPath : brandPath"
      fill="var(--auriga-mark-color, #fff)"
      fill-rule="evenodd"
    />
  </svg>
</template>
