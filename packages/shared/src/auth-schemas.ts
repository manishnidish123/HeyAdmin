import { z } from 'zod';
import { MEMBER_ROLES, ONBOARDING_STEPS } from './roles';

/** Lowercased, trimmed email. Stored and compared in this form everywhere. */
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

/**
 * Length-based password policy (NIST style): long enough to resist guessing, no composition
 * rules. 128 max prevents abuse of the hashing cost.
 */
export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters');

export const registerSchema = z.object({
  companyName: z.string().trim().min(2).max(100),
  name: z.string().trim().min(1).max(100),
  email: emailSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  // No policy check on login: never reveal the rules to someone guessing.
  password: z.string().min(1).max(128),
});

export const tokenSchema = z.object({ token: z.string().min(20).max(200) });

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
});

export const activeTenantSchema = z.object({ tenantId: z.uuid() });

export const onboardingUpdateSchema = z.object({
  step: z.enum(ONBOARDING_STEPS),
  done: z.boolean(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

export const inviteAgentSchema = z.object({
  email: emailSchema,
  role: z.enum(MEMBER_ROLES).default('FIELD_AGENT'),
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(20).max(200),
  name: z.string().trim().min(1).max(100),
  password: passwordSchema,
});

export const updateMemberSchema = z
  .object({
    phone: z
      .string()
      .trim()
      .max(30)
      .regex(/^[+(\d][\d\s().-]*$/, 'Enter a valid phone number')
      .nullable(),
    role: z.enum(MEMBER_ROLES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export type InviteAgentInput = z.infer<typeof inviteAgentSchema>;

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);

const territoryFields = {
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  description: z.string().trim().max(500).nullable(),
  centerLat: latitude.nullable(),
  centerLng: longitude.nullable(),
  radiusM: z.number().int().min(1).max(1_000_000).nullable(),
};

/** A map area is optional, but if given it must be complete: centre point and radius together. */
const completeArea = (v: { centerLat?: unknown; centerLng?: unknown; radiusM?: unknown }) => {
  const set = [v.centerLat, v.centerLng, v.radiusM].filter((x) => x != null).length;
  return set === 0 || set === 3;
};
const areaMessage = {
  message: 'Provide latitude, longitude and radius together, or none of them',
  path: ['centerLat'],
};

export const createTerritorySchema = z
  .object({
    name: territoryFields.name,
    description: territoryFields.description.optional(),
    centerLat: territoryFields.centerLat.optional(),
    centerLng: territoryFields.centerLng.optional(),
    radiusM: territoryFields.radiusM.optional(),
  })
  .refine(completeArea, areaMessage);

export const updateTerritorySchema = z
  .object({
    name: territoryFields.name,
    description: territoryFields.description,
    centerLat: territoryFields.centerLat,
    centerLng: territoryFields.centerLng,
    radiusM: territoryFields.radiusM,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update')
  .refine(
    // A patch touching any area field must set them all (or clear them all).
    (v) => {
      const keys = ['centerLat', 'centerLng', 'radiusM'] as const;
      const touched = keys.filter((k) => k in v);
      return touched.length === 0 || (touched.length === 3 && completeArea(v));
    },
    areaMessage,
  );

export const assignAgentSchema = z.object({ memberId: z.uuid() });

export type CreateTerritoryInput = z.infer<typeof createTerritorySchema>;
