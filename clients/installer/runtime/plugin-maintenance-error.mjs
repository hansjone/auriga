import { randomUUID } from 'node:crypto';

const MAX_MAINTENANCE_HISTORY = 30;
const maintenanceHistory = [];

/** Return recent sanitized plugin maintenance diagnostics (newest first). */
export function recentMaintenanceDiagnostics(limit = 20) {
  const n = Math.max(1, Math.min(MAX_MAINTENANCE_HISTORY, Number(limit) || 20));
  return maintenanceHistory.slice(-n).reverse();
}

/** Look up a sanitized maintenance diagnostic by operationId. */
export function findMaintenanceDiagnostic(operationId) {
  if (typeof operationId !== 'string' || !operationId) return undefined;
  return maintenanceHistory.find((entry) => entry.operationId === operationId);
}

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
  const diagnostic = { stage: 'remove', reason, exitCode, operationId };
  maintenanceHistory.push({
    at: new Date().toISOString(),
    ...diagnostic,
    ...(typeof result.signal === 'string' ? { signal: result.signal } : {}),
    ...(typeof result.error?.code === 'string'
      ? { errorCode: result.error.code }
      : {}),
  });
  if (maintenanceHistory.length > MAX_MAINTENANCE_HISTORY) {
    maintenanceHistory.splice(
      0,
      maintenanceHistory.length - MAX_MAINTENANCE_HISTORY,
    );
  }
  return Object.assign(
    new Error(
      `managed plugin removal failed [desktop.plugin_maintenance_failed/remove/${reason}; exit=${exitCode ?? 'none'}; operation=${operationId}]`,
    ),
    {
      code: 'desktop.plugin_maintenance_failed',
      diagnostic,
    },
  );
}
