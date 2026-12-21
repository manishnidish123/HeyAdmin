import { useQuery } from '@tanstack/react-query';
import type { MemberRole, OnboardingStep } from '@hey-agent/shared';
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
