import { z } from 'zod';
import { emailSchema } from './auth-schemas';

export const LEAD_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Blank input from a form means "not provided". */
const blankToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

const optionalText = (max: number) =>
  z.preprocess(blankToNull, z.string().trim().max(max).nullable()).optional();

const optionalEmail = z.preprocess(blankToNull, emailSchema.nullable()).optional();

/** Digits after stripping formatting. 7-15 digits covers local through E.164 numbers. */
const optionalPhone = z
  .preprocess(
    blankToNull,
    z
      .string()
      .trim()
      .max(30)
      .regex(/^[+(\d][\d\s().-]*$/, 'Enter a valid phone number')
      .refine((v) => {
        const digits = v.replace(/\D/g, '').length;
        return digits >= 7 && digits <= 15;
      }, 'Phone number must have 7 to 15 digits')
      .nullable(),
  )
  .optional();

const leadFields = {
  firstName: z.string().trim().min(1, 'First name is required').max(80),
  lastName: z.string().trim().min(1, 'Last name is required').max(80),
  email: optionalEmail,
  phone: optionalPhone,
  companyName: optionalText(120),
  address: optionalText(200),
  city: optionalText(80),
  state: optionalText(80),
  postalCode: optionalText(20),
  country: optionalText(80),
  source: optionalText(80),
  notes: optionalText(2000),
  status: z.enum(LEAD_STATUSES),
  territoryId: z.uuid().nullable().optional(),
  assignedMemberId: z.uuid().nullable().optional(),
};

export const createLeadSchema = z.object({
  ...leadFields,
  status: leadFields.status.default('NEW'),
});

export const updateLeadSchema = z
  .object({ ...leadFields, firstName: leadFields.firstName, lastName: leadFields.lastName })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const assignLeadSchema = z.object({ memberId: z.uuid().nullable() });

export const listLeadsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  territoryId: z.uuid().optional(),
  agentId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(['newest', 'oldest', 'name']).default('newest'),
});

const dateTime = z.iso.datetime({ offset: true });

export const createVisitSchema = z
  .object({
    visitedAt: dateTime.optional(),
    outcome: optionalText(100),
    notes: optionalText(2000),
    nextFollowUpAt: z.preprocess(blankToNull, dateTime.nullable()).optional(),
  })
  .refine(
    (v) =>
      !v.nextFollowUpAt ||
      new Date(v.nextFollowUpAt).getTime() > new Date(v.visitedAt ?? Date.now()).getTime(),
    { message: 'Follow-up must be after the visit', path: ['nextFollowUpAt'] },
  );

export const updateVisitSchema = z
  .object({
    outcome: optionalText(100),
    notes: optionalText(2000),
    nextFollowUpAt: z.preprocess(blankToNull, dateTime.nullable()).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export type CreateLeadInput = z.infer<typeof createLeadSchema>;
export type ListLeadsQuery = z.infer<typeof listLeadsQuerySchema>;
