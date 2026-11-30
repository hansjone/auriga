import { describe, expect, it } from 'vitest';
import {
  validateInstallations,
  type InstallationSnapshot,
} from '../src/desktop-catalog';

describe('native plugin observation contract', () => {
  it.each(['installed', 'not_installed', 'unknown'])(
    'accepts %s without treating cloud intent as local truth',
    (state) => {
      const snapshot = {
        items: [
          {
            resource: { identity: { kind: 'plugin' } },
            pluginObservation: { state, enabled: false },
          },
        ],
      } as InstallationSnapshot;
      expect(validateInstallations(snapshot)).toBe(snapshot);
    },
  );
  it.each([
    { state: 'applied' },
    { state: 'installed', enabled: 'yes' },
    { state: 'unknown', version: 1 },
    null,
  ])('rejects malformed observation %j', (pluginObservation) => {
    const snapshot = {
      items: [
        { resource: { identity: { kind: 'plugin' } }, pluginObservation },
      ],
    } as unknown as InstallationSnapshot;
    expect(() => validateInstallations(snapshot)).toThrow('invalid');
  });
});
