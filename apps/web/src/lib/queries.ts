import { useQuery } from '@tanstack/react-query';
import type { LeadStatus, MemberRole, OnboardingStep } from '@hey-agent/shared';
import { api, ApiError } from './api';

export interface Membership {
  role: MemberRole;
  tenant: { id: string; name: string; slug: string; status: string };
}
export interface Me {
  user: { id: string; email: string; name: string; isPlatformAdmin: boolean };
  activeTenantId: string | null;
  memberships: Membership[];
}
export interface DashboardData {
  scope: 'company' | 'self';
  tenant: { id: string; name: string };
  counts: {
    agents: number | null;
    pendingInvitations: number | null;
    territories: number | null;
    leads: number;
    visitsThisWeek: number;
    followUpsDue: number;
  };
  leadsByStatus: Record<string, number>;
  recentLeads: {
    id: string;
    name: string;
    companyName: string | null;
    status: string;
    createdAt: string;
  }[];
  hubspot: { connected: boolean; portalId: string | null; failedSyncs: number };
}
export interface OnboardingData {
  steps: { step: OnboardingStep; done: boolean }[];
}

/** The signed-in user, or null when signed out (a 401 is a normal state, not an error). */
export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async (): Promise<Me | null> => {
      try {
        return await api.get<Me>('/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}

export const useDashboard = (tenantId: string) =>
  useQuery({
    queryKey: ['dashboard', tenantId],
    queryFn: () => api.get<DashboardData>(`/t/${tenantId}/dashboard`),
  });

export const useOnboarding = (tenantId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['onboarding', tenantId],
    queryFn: () => api.get<OnboardingData>(`/t/${tenantId}/onboarding`),
    enabled,
  });

export interface AgentMember {
  id: string;
  name: string;
  email: string;
  role: MemberRole;
  status: 'ACTIVE' | 'DEACTIVATED';
  phone: string | null;
  joinedAt: string;
}
export interface PendingInvitation {
  id: string;
  email: string;
  role: MemberRole;
  expiresAt: string;
  expired: boolean;
}
export interface AgentsData {
  members: AgentMember[];
  invitations: PendingInvitation[];
}
export interface InvitationPreview {
  email: string;
  companyName: string;
  role: MemberRole;
  hasAccount: boolean;
}

export const useAgents = (tenantId: string, enabled = true) =>
  useQuery({
    queryKey: ['agents', tenantId],
    queryFn: () => api.get<AgentsData>(`/t/${tenantId}/agents`),
    enabled,
  });

export interface Territory {
  id: string;
  name: string;
  description: string | null;
  centerLat: number | null;
  centerLng: number | null;
  radiusM: number | null;
  agentCount: number;
  createdAt: string;
}
export interface TerritoryDetail extends Territory {
  /** Empty for field agents: colleagues' details are admin-only. */
  agents: { memberId: string; name: string; email: string; status: string }[];
}

export const useTerritories = (tenantId: string) =>
  useQuery({
    queryKey: ['territories', tenantId],
    queryFn: () => api.get<{ territories: Territory[] }>(`/t/${tenantId}/territories`),
  });

export const useTerritory = (tenantId: string, id: string) =>
  useQuery({
    queryKey: ['territory', tenantId, id],
    queryFn: () => api.get<TerritoryDetail>(`/t/${tenantId}/territories/${id}`),
    retry: false,
  });

export interface Lead {
  id: string;
  firstName: string;
  lastName: string;
  name: string;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  status: LeadStatus;
  source: string | null;
  notes: string | null;
  syncStatus: string;
  territory: { id: string; name: string } | null;
  assignedTo: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
}
export interface LeadList {
  items: Lead[];
  total: number;
  page: number;
  pageSize: number;
}
export interface Visit {
  id: string;
  leadId: string;
  visitedAt: string;
  outcome: string | null;
  notes: string | null;
  nextFollowUpAt: string | null;
  by: { id: string; name: string };
}
export interface FollowUp {
  visitId: string;
  leadId: string;
  leadName: string;
  companyName: string | null;
  assignedTo: string | null;
  lastOutcome: string | null;
  dueAt: string;
  overdue: boolean;
}
export interface DuplicateCandidate {
  id: string | null;
  name: string;
  companyName: string | null;
  status: string;
  email: string | null;
  phone: string | null;
  assignedTo: string | null;
  matchedOn: ('email' | 'phone')[];
  ownedByYou: boolean;
}
export interface LeadFilters {
  q?: string;
  status?: string;
  territoryId?: string;
  agentId?: string;
  page?: number;
}

export const useLeads = (tenantId: string, filters: LeadFilters) =>
  useQuery({
    queryKey: ['leads', tenantId, filters],
    queryFn: () => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(filters))
        if (v && !(k === 'page' && v === 1)) params.set(k, String(v));
      const qs = params.toString();
      return api.get<LeadList>(`/t/${tenantId}/leads${qs ? `?${qs}` : ''}`);
    },
    placeholderData: (prev) => prev,
  });

export const useLead = (tenantId: string, id: string) =>
  useQuery({
    queryKey: ['lead', tenantId, id],
    queryFn: () => api.get<Lead>(`/t/${tenantId}/leads/${id}`),
    retry: false,
  });

export const useVisits = (tenantId: string, leadId: string) =>
  useQuery({
    queryKey: ['visits', tenantId, leadId],
    queryFn: () => api.get<{ visits: Visit[] }>(`/t/${tenantId}/leads/${leadId}/visits`),
  });

export const useFollowUps = (tenantId: string) =>
  useQuery({
    queryKey: ['follow-ups', tenantId],
    queryFn: () => api.get<{ followUps: FollowUp[] }>(`/t/${tenantId}/follow-ups`),
  });

export interface HubSpotStatus {
  configured: boolean;
  connected: boolean;
  installation: {
    status: 'ACTIVE' | 'DISCONNECTED' | 'REVOKED';
    portalId: string;
    scopes: string[];
    installedAt: string;
    disconnectedAt: string | null;
  } | null;
}

export const useHubSpot = (tenantId: string) =>
  useQuery({
    queryKey: ['hubspot', tenantId],
    queryFn: () => api.get<HubSpotStatus>(`/t/${tenantId}/hubspot`),
  });

export interface MappingRow {
  localField: string;
  label: string;
  hubspotProperty: string;
  overwritePolicy: 'NEVER' | 'IF_EMPTY' | 'ALWAYS';
  enabled: boolean;
  isDefault: boolean;
}
export const useMappings = (tenantId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['hubspot-mappings', tenantId],
    queryFn: () =>
      api.get<{ leadIdProperty: string; mappings: MappingRow[] }>(
        `/t/${tenantId}/hubspot/mappings`,
      ),
    enabled,
  });

export interface SyncOverview {
  summary: { synced: number; pending: number; failed: number; notSynced: number };
  jobs: {
    id: string;
    status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
    attempts: number;
    nextAttemptAt: string | null;
    errorCode: string | null;
    error: string | null;
    updatedAt: string;
    lead: { id: string; name: string };
  }[];
}
export const useSyncOverview = (tenantId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['hubspot-sync', tenantId],
    queryFn: () => api.get<SyncOverview>(`/t/${tenantId}/hubspot/sync`),
    enabled,
    // Jobs finish in the background, so keep the page fresh while it is open.
    refetchInterval: 10_000,
  });

export type ReportName =
  'agent-leads' | 'territory-leads' | 'lead-status' | 'visits' | 'follow-ups' | 'sync';
export interface ReportData {
  name: ReportName;
  title: string;
  columns: { key: string; label: string }[];
  rows: Record<string, string | number | boolean | null>[];
  truncated: boolean;
  range: { from: string | null; to: string | null };
}
export interface ReportRange {
  from?: string;
  to?: string;
}
export const reportPath = (
  tenantId: string,
  name: ReportName,
  range: ReportRange,
  format?: 'csv',
) => {
  const params = new URLSearchParams();
  if (range.from) params.set('from', range.from);
  if (range.to) params.set('to', range.to);
  if (format) params.set('format', format);
  const qs = params.toString();
  return `/t/${tenantId}/reports/${name}${qs ? `?${qs}` : ''}`;
};
export const useReport = (tenantId: string, name: ReportName, range: ReportRange, enabled = true) =>
  useQuery({
    queryKey: ['report', tenantId, name, range],
    queryFn: () => api.get<ReportData>(reportPath(tenantId, name, range)),
    placeholderData: (prev) => prev,
    retry: false,
    enabled,
  });
