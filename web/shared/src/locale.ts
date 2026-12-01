import type { LocalizedText } from './generated/steps';

/** Pick text for the active locale; fall back to en, then any value. */
export function pickLocalized(
  text: LocalizedText | undefined,
  locale: string,
): string {
  if (!text) return '';
  return text[locale] ?? text.en ?? Object.values(text)[0] ?? '';
}

export type BilingualText = { en: string; 'zh-CN': string };

export function isBilingual(value: unknown): value is BilingualText {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as BilingualText).en === 'string' &&
    typeof (value as BilingualText)['zh-CN'] === 'string' &&
    !!(value as BilingualText).en.trim() &&
    !!(value as BilingualText)['zh-CN'].trim()
  );
}

/** Market displayName/description: bilingual object, legacy string, or fallback. */
export function pickResourceText(
  value: unknown,
  locale: string | undefined,
  fallback = '',
): string {
  if (isBilingual(value) || (value && typeof value === 'object')) {
    const key = locale?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
    return pickLocalized(value as LocalizedText, key) || fallback;
  }
  if (typeof value === 'string' && value.trim()) return value.trim();
  return fallback;
}

export function bilingualDraft(value: unknown): BilingualText {
  if (isBilingual(value))
    return { en: value.en.trim(), 'zh-CN': value['zh-CN'].trim() };
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as { en?: unknown }).en === 'string'
  ) {
    const en = String((value as { en: string }).en).trim();
    const zh = String(
      (value as { 'zh-CN'?: string })['zh-CN'] ?? '',
    ).trim();
    return { en, 'zh-CN': zh };
  }
  if (typeof value === 'string' && value.trim())
    return { en: value.trim(), 'zh-CN': '' };
  return { en: '', 'zh-CN': '' };
}
