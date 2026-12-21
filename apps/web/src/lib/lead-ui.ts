import { LEAD_STATUSES, type LeadStatus } from '@hey-agent/shared';

export const STATUS_LABEL: Record<LeadStatus, string> = {
  NEW: 'New',
  CONTACTED: 'Contacted',
  QUALIFIED: 'Qualified',
  PROPOSAL: 'Proposal',
  WON: 'Won',
  LOST: 'Lost',
};
export const STATUS_OPTIONS = LEAD_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }));

export const STATUS_TONE: Record<LeadStatus, 'info' | 'success' | 'neutral' | 'warning'> = {
  NEW: 'info',
  CONTACTED: 'info',
  QUALIFIED: 'warning',
  PROPOSAL: 'warning',
  WON: 'success',
  LOST: 'neutral',
};

export const VISIT_OUTCOMES = [
  'Interested',
  'Not interested',
  'No answer',
  'Left information',
  'Meeting booked',
  'Deal closed',
];

/** <input type="datetime-local"> gives local time without zone; the API wants an ISO instant. */
export const localToIso = (value: string): string | null =>
  value ? new Date(value).toISOString() : null;

export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
