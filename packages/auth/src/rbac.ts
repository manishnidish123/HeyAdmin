import type { MemberRole } from '@hey-agent/shared';

/** Every permission-checked action in the tenant API. Extend as modules are built. */
export const ACTIONS = [
  'dashboard:read',
  'onboarding:read',
  'onboarding:write',
  'company:read',
  'company:write',
  'agents:read',
  'agents:write',
  'territories:read',
  'territories:write',
  'leads:read',
  'leads:write',
  'leads:assign',
  'leads:delete',
  'visits:write',
  'hubspot:manage',
  'reports:read', // admin: company-wide reports, including HubSpot sync problems
  'reports:view', // every member: reports narrowed to their own leads and visits
] as const;
export type Action = (typeof ACTIONS)[number];

const FIELD_AGENT_ACTIONS: readonly Action[] = [
  'dashboard:read',
  'territories:read', // narrowed to assigned territories by the service layer
  'leads:read', // narrowed to own leads
  'leads:write',
  'visits:write',
  'reports:view',
];

// Deny by default: a role only gets what is listed here.
const PERMISSIONS: Record<MemberRole, ReadonlySet<Action>> = {
  COMPANY_ADMIN: new Set(ACTIONS),
  FIELD_AGENT: new Set(FIELD_AGENT_ACTIONS),
};

export function can(role: MemberRole, action: Action): boolean {
  return PERMISSIONS[role].has(action);
}
