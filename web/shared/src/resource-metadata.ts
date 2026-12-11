import { isBilingual } from './locale';
import type { components } from './generated/resource';

export type ResourceTags = components['schemas']['BilingualTags'];
export type ResourceTagOptions = NonNullable<
  components['schemas']['UnifiedPackagePage']['tagOptions']
>;

export function splitResourceTags(value: string): string[] {
  return value
    .split(/[,，\n]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function validResourceTags(value: unknown): value is ResourceTags {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2)
    return false;
  const tags = value as ResourceTags;
  return [tags.en, tags['zh-CN']].every(
    (list) =>
      Array.isArray(list) &&
      list.length >= 1 &&
      list.length <= 5 &&
      new Set(list).size === list.length &&
      list.every(
        (tag) =>
          typeof tag === 'string' &&
          tag.length > 0 &&
          [...tag].length <= 32 &&
          tag === tag.trim() &&
          !/[,\r\n]/.test(tag),
      ),
  );
}

export function validResourceUsage(value: unknown) {
  return (
    isBilingual(value) &&
    Object.keys(value).length === 2 &&
    [...value.en].length <= 4096 &&
    [...value['zh-CN']].length <= 4096
  );
}

export function readResourceTagOptions(
  value: unknown,
): ResourceTagOptions | undefined {
  if (!value || typeof value !== 'object') return;
  const options = value as ResourceTagOptions;
  if (
    [options.en, options['zh-CN']].every(
      (list) =>
        Array.isArray(list) &&
        list.every((tag) => typeof tag === 'string' && tag.trim()),
    )
  )
    return options;
}
