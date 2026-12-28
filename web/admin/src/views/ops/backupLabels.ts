import type { OpsBackups } from '../../admin/opsRuntimeApi';

type Item = OpsBackups['items'][number];
export function backupLabel(item: Item) {
  if (item.cancelPending) return 'opsCancelPending';
  if (item.deleteRequestedAt) return 'opsDeletePending';
  switch (item.status) {
    case 'queued':
      return 'opsBackupQueued';
    case 'running':
      return 'opsBackupRunning';
    case 'failed':
      return 'opsBackupFailed';
    case 'succeeded':
      return 'opsBackupSucceeded';
    default:
      return 'unknown';
  }
}

export function coverageLabel(item: Item) {
  if (item.status === 'failed' || item.cancelPending) return 'opsNoArchive';
  if (item.status === 'queued' || item.status === 'running')
    return 'opsWaitingCoverage';
  if (item.status === 'succeeded' && (!item.format || item.format === 'dump'))
    return 'opsLegacy';
  return 'opsCoverageMissing';
}

export function reasonLabel(reason: string) {
  switch (reason) {
    case 'backup_storage_low':
      return 'opsReasonStorage';
    case 'worker_interrupted':
      return 'opsReasonWorker';
    case 'pg_dump_timeout':
      return 'opsReasonTimeout';
    case 'pg_dump_failed':
      return 'opsReasonDump';
    case 'pg_database_missing':
      return 'opsReasonMissing';
    case 'pg_database_probe_failed':
      return 'opsReasonProbe';
    case 'pg_cancel_failed':
      return 'opsReasonCancel';
    case 'archive_already_exists':
      return 'opsReasonExists';
  }
}

export function auditLabel(code?: string) {
  switch (code) {
    case 'ticket_issued':
      return 'opsActTicket';
    case 'download':
      return 'opsActDownload';
    case 'delete_requested':
      return 'opsActDelete';
    case 'granted':
      return 'opsGranted';
    case 'started':
      return 'opsStarted';
    case 'completed':
      return 'opsComplete';
    case 'failed':
      return 'opsFailedTransfer';
    case 'queued':
      return 'opsRequestQueued';
  }
}

export function localTime(raw?: string, locale = 'zh-CN') {
  if (!raw || !Number.isFinite(Date.parse(raw))) return raw || '—';
  return new Date(raw).toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    hour12: false,
  });
}
