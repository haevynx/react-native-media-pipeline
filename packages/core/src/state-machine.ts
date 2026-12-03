import { InvalidStateTransitionError } from './errors';
import type { JobStatus } from './types';

export interface TransitionOptions {
  supportsPause?: boolean;
}

const ALLOWED_TRANSITIONS: Readonly<Record<JobStatus, ReadonlySet<JobStatus>>> = {
  queued: new Set<JobStatus>(['preparing', 'ready', 'cancelled']),
  preparing: new Set<JobStatus>(['ready', 'retry_wait', 'failed', 'cancelled']),
  ready: new Set<JobStatus>(['uploading', 'cancelled']),
  uploading: new Set<JobStatus>(['verifying', 'completed', 'retry_wait', 'failed', 'cancelled']),
  paused: new Set<JobStatus>(['uploading', 'cancelled']),
  retry_wait: new Set<JobStatus>(['preparing', 'ready', 'cancelled']),
  verifying: new Set<JobStatus>(['completed', 'retry_wait', 'failed', 'cancelled']),
  failed: new Set<JobStatus>(['queued']),
  cancelled: new Set<JobStatus>(['queued']),
  completed: new Set<JobStatus>(),
};

const TERMINAL_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>([
  'completed',
  'failed',
  'cancelled',
]);

export function canTransition(from: JobStatus, to: JobStatus, opts?: TransitionOptions): boolean {
  if (from === 'uploading' && to === 'paused') {
    return opts?.supportsPause === true;
  }
  return ALLOWED_TRANSITIONS[from].has(to);
}

export function assertTransition(from: JobStatus, to: JobStatus, opts?: TransitionOptions): void {
  if (!canTransition(from, to, opts)) {
    throw new InvalidStateTransitionError(from, to);
  }
}

export function isTerminalStatus(status: JobStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}
