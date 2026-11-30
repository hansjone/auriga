import { randomUUID } from 'node:crypto';

/** Classify locally; never expose raw child output, paths or credentials. */
export function pluginMaintenanceError(result) {
  const output =
    String(result.stderr ?? '') + '\n' + String(result.stdout ?? '');
  const reason =
    result.error?.code === 'ETIMEDOUT'
      ? 'timeout'
      : /Unknown option:\s*['"]ignore-pnpmfile['"]/.test(output)
        ? 'pnpm_option_incompatible'
        : result.error
          ? 'spawn_failed'
          : 'command_failed';
  const operationId = randomUUID();
  const exitCode = Number.isInteger(result.status) ? result.status : null;
  return Object.assign(
    new Error(
      `managed plugin removal failed [desktop.plugin_maintenance_failed/remove/${reason}; exit=${exitCode ?? 'none'}; operation=${operationId}]`,
    ),
    {
      code: 'desktop.plugin_maintenance_failed',
      diagnostic: { stage: 'remove', reason, exitCode, operationId },
    },
  );
}
