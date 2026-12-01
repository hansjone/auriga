import { describe, expect, it } from 'vitest';
import {
  departmentDisplay,
  formatResourceTime,
  resourceIcon,
} from '../src/market-ui';

describe('market-ui helpers', () => {
  it('keeps a short department path intact and shortens nested paths', () => {
    expect(departmentDisplay('研发')).toEqual({ text: '研发' });
    expect(departmentDisplay('集团 / 研发中心 / 平台组')).toEqual({
      text: '平台组',
      title: '集团 / 研发中心 / 平台组',
    });
    expect(departmentDisplay('A>B>C')).toEqual({
      text: 'C',
      title: 'A>B>C',
    });
  });

  it('formats finite timestamps and ignores invalid values', () => {
    expect(
      formatResourceTime('2026-09-01T08:00:00Z', 'en'),
    ).toMatch(/2026/);
    expect(formatResourceTime('not-a-date', 'zh-CN')).toBeUndefined();
  });

  it('builds distinct plugin and skill icons', () => {
    const plugin = resourceIcon('plugin');
    const skill = resourceIcon('skill');
    expect(plugin.className).toBe('resource-icon');
    expect(plugin.querySelector('path')?.getAttribute('d')).not.toBe(
      skill.querySelector('path')?.getAttribute('d'),
    );
  });
});
