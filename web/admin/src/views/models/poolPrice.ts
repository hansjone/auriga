import type { RelayPool, Usage } from '../../admin/relayApi';

// Use decimal text on both sides of the input. A float in USD can lose a
// micro near the largest amount accepted by the gateway.
export function poolPriceMicros(text: string): number | null {
  const value = text.trim();
  if (!/^(?:[0-9]+(?:\.[0-9]{1,6})?|\.[0-9]{1,6})$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const micros = Number((whole || '0') + fraction.padEnd(6, '0'));
  return Number.isSafeInteger(micros) && micros > 0 ? micros : null;
}

export function poolPriceText(micros: number): string {
  if (!Number.isSafeInteger(micros) || micros <= 0) return '';
  const digits = String(micros).padStart(7, '0');
  const fraction = digits.slice(-6).replace(/0+$/, '');
  return digits.slice(0, -6) + (fraction ? '.' + fraction : '');
}

function isDefaultVersion(
  poolId: string | undefined,
  currency: string,
  version?: string,
) {
  return (
    poolId === 'auriga' &&
    currency === 'USD' &&
    version === 'auriga-placeholder'
  );
}

// Older clients could change prices without changing this version name.
// A historical version match says nothing about the rates used for that request.
export function hasPlaceholderVersion(row: Usage) {
  return isDefaultVersion(row.modelId, row.currency, row.priceVersion);
}

export function hasPlaceholderPrice(pool: RelayPool) {
  const { price } = pool;
  return (
    isDefaultVersion(pool.id, price.currency, price.version) &&
    price.inputMicrosPerMillionTokens === 1 &&
    price.outputMicrosPerMillionTokens === 1
  );
}
