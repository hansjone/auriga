import { describe, expect, it } from 'vitest';
import { loginReturnTo } from '../src/login-return';

describe('UAC login return destination', () => {
  it.each([
    '/',
    '/account/security',
    '/account/security?tab=keys#current',
    '/account/security?q=%E8%AE%BE%E5%A4%87',
    '/apps?tab=recent#selected',
    '/%E8%B4%A6%E5%8F%B7',
  ])('retains a local destination %s', (value) => {
    expect(loginReturnTo(value)).toBe(value);
  });
  it.each([
    undefined,
    null,
    ['/account'],
    '',
    'https://other.example/',
    '//other.example/',
    '/\\other.example/',
    '/%2fother.example/',
    '/%5cother.example/',
    '/account\n',
    '/%0aaccount',
    '/%broken',
    '/account/security?tab=%5C',
    '/account/security?q=%0d',
    '/account/security#one#two',
    '/account/security?tab=<unknown>',
    '/account/security?q=%',
  ])('rejects unsafe or ambiguous input %s', (value) => {
    expect(loginReturnTo(value)).toBeUndefined();
  });
  it('applies the IAM length limit to the entire target', () => {
    const limit = '/account/security?tab='.padEnd(2048, 'a');
    expect(loginReturnTo(limit)).toBe(limit);
    expect(loginReturnTo(limit + 'a')).toBeUndefined();
  });
});
