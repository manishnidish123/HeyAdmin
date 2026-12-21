/** Tenant roles stored on TenantMember. Platform admin is a flag on User, not a tenant role. */
export const MEMBER_ROLES = ['COMPANY_ADMIN', 'FIELD_AGENT'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** Onboarding checklist steps, in the order shown to a new company admin. */
export const ONBOARDING_STEPS = [
  'company_profile',
  'add_agents',
  'create_territories',
  'connect_hubspot',
  'configure_properties',
  'first_customer',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
