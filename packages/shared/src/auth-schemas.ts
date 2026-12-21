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
      .regex(/^[+\d][\d\s().-]*$/, 'Enter a valid phone number')
      .nullable(),
    role: z.enum(MEMBER_ROLES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export type InviteAgentInput = z.infer<typeof inviteAgentSchema>;
