import type { SubmitRequest } from '../../generated/network/SubmitRequest.js';

export interface Submission {
  request: SubmitRequest;
  bindingId: string;
  sourceSnapshot: {
    binding: import('../host/ledger.js').Binding;
    registration: import('../host/ledger.js').LocalRegistration;
    bindingRevision: string | null;
  } | null;
  expiresAt: number;
  result: string | null;
  failure?: string;
  /** Before the transport boundary, recovery may only query the original key. */
  recovery?: 'lookup' | 'retry' | 'cancelled' | 'manual';
  operation?: string;
  inputDigest?: string;
}
export interface Intake {
  delivery: any;
  recipientId: string;
  local: string;
  bindingId: string;
  hostSessionId: string;
  attemptId: string;
  epoch: string;
  stateVersion: string;
  receiveVersion?: string;
  stage:
    | 'received'
    | 'admit_requested'
    | 'admitted'
    | 'invoking'
    | 'accepted'
    | 'committed';
  admission: any;
  receipt: any;
}
export interface DurableState {
  remote?: import('../remote/manager.js').Row[];
  producerEpoch: string;
  submissions: Record<string, Submission>;
  /** Native continuation waiting for its first durable submission. */
  routes?: Record<string, { key: string; inputDigest: string }>;
  receive: Record<string, { enabled: boolean; version: string; pending: any }>;
  inbound: Record<string, Intake>;
  /** Full verified terminal envelopes, keyed by mail_seq; never host receipts. */
  terminal?: Record<string, any>;
  resumeCursor: string;
}
