import { describe, expect, it } from 'vitest';
import {
  departmentDisplay,
  formatResourceTime,
  pageWindow,
  resourceIcon,
} from '../src/market-ui';

describe('market-ui helpers', () => {
  it('shows first, current, adjacent and last pages without redundant ellipses', () => {
    expect(pageWindow(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pageWindow(1, 10)).toEqual([1, 2, '…', 10]);
    expect(pageWindow(3, 10)).toEqual([1, 2, 3, 4, '…', 10]);
    expect(pageWindow(5, 10)).toEqual([1, '…', 4, 5, 6, '…', 10]);
    expect(pageWindow(8, 10)).toEqual([1, '…', 7, 8, 9, 10]);
    expect(pageWindow(10, 10)).toEqual([1, '…', 9, 10]);
  });

  it('keeps single departments and omits only the last level of nested paths', () => {
    expect(departmentDisplay('  ')).toBeUndefined();
    expect(departmentDisplay(' / / ')).toBeUndefined();
    expect(departmentDisplay('研发 | 工具')).toEqual({
      text: '研发',
      title: '研发 | 工具',
    });
    expect(departmentDisplay('集团\\中心\\研发\\平台组')).toEqual({
      text: '集团 / 中心 / 研发',
      title: '集团\\中心\\研发\\平台组',
    });
    expect(departmentDisplay('研发')).toEqual({ text: '研发' });
    expect(departmentDisplay('集团 / 研发中心 / 平台组')).toEqual({
      text: '集团 / 研发中心',
      title: '集团 / 研发中心 / 平台组',
    });
    expect(departmentDisplay('A>B>C')).toEqual({
      text: 'A / B',
      title: 'A>B>C',
    });
  });

  it('formats finite timestamps and ignores invalid values', () => {
    expect(formatResourceTime('2026-09-01T08:00:00Z', 'en')).toMatch(/2026/);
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
