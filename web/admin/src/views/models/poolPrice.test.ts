import { mount } from '@vue/test-utils';
import { createAurigaI18n } from '@auriga/shared';
import PoolPriceInput from './PoolPriceInput.vue';
import { it, expect } from 'vitest';
import { poolPriceMicros, poolPriceText } from './poolPrice';
import { formatUsd } from './relayFormat';
it.each([
  ['1', 1_000_000],
  ['0.000001', 1],
  ['.25', 250_000],
  [' 1.000002 ', 1_000_002],
  ['0000005.50', 5_500_000],
  ['9007199254.740991', Number.MAX_SAFE_INTEGER],
] as const)('parses the USD value %s exactly', (v, expected) => {
  expect(poolPriceMicros(v)).toBe(expected);
  expect(poolPriceMicros(poolPriceText(expected))).toBe(expected);
});
it.each([
  '',
  '0',
  '0.000000',
  '0.0000009',
  '-1',
  '1.0000001',
  '1e-6',
  'Infinity',
  '1,000',
  '3,25',
  '12.',
  '9007199254.740992',
  'NaN',
])('rejects ambiguous, rounded or invalid price %s', (v) => {
  expect(poolPriceMicros(v)).toBeNull();
});
it('cannot round away the last micro near the API limit', () => {
  for (let i = 0; i < 1000; i++) {
    const n = Number.MAX_SAFE_INTEGER - i;
    expect(poolPriceMicros(poolPriceText(n))).toBe(n);
  }
  expect(formatUsd(Number.MAX_SAFE_INTEGER)).toBe('$9,007,199,254.740991');
  expect(poolPriceText(0)).toBe('');
  expect(poolPriceText(Number.MAX_SAFE_INTEGER + 1)).toBe('');
});
it('labels dollar entry in English and preserves the literal decimal text', async () => {
  const v = mount(PoolPriceInput, {
    props: { modelValue: '0.000001', name: 'inputPrice', kind: 'priceInput' },
    global: { plugins: [createAurigaI18n('en')] },
  });
  try {
    expect(v.text()).toContain('Input price per million tokens (USD)');
    expect(v.text()).toContain('$0.000001');
    await v.get('input').setValue('3.000042');
    expect(v.emitted('update:modelValue')).toEqual([['3.000042']]);
    await v.setProps({ modelValue: '3.0000429' });
    expect(v.text()).toContain('six decimal places');
  } finally {
    v.unmount();
  }
});
