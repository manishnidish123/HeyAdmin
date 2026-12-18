export const ROLES = ['PLATFORM_ADMIN', 'COMPANY_ADMIN', 'FIELD_AGENT'] as const;
export type Role = (typeof ROLES)[number];
