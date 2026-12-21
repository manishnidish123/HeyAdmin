import type { OverwritePolicy } from '@hey-agent/database';

/** Hey! Agent lead fields that can be sent to HubSpot. `notes` is deliberately not offered. */
export const LOCAL_FIELDS = [
  'firstName',
  'lastName',
  'email',
  'phone',
  'companyName',
  'address',
  'city',
  'state',
  'postalCode',
  'country',
  'source',
  'status',
  'assignedAgent',
  'territory',
] as const;
export type LocalField = (typeof LOCAL_FIELDS)[number];

export const LOCAL_FIELD_LABEL: Record<LocalField, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  phone: 'Phone',
  companyName: 'Company',
  address: 'Address',
  city: 'City',
  state: 'State',
  postalCode: 'Postal code',
  country: 'Country',
  source: 'Lead source',
  status: 'Lead status',
  assignedAgent: 'Assigned agent',
  territory: 'Territory',
};

/** The unique contact property that makes upserts idempotent. Always sent; not mappable. */
export const LEAD_ID_PROPERTY = 'hey_agent_lead_id';
export const PROPERTY_GROUP = 'heyagent';

export interface Mapping {
  localField: LocalField;
  hubspotProperty: string;
  overwritePolicy: OverwritePolicy;
  enabled: boolean;
}

/**
 * Standard HubSpot properties never clobber what a sales rep typed in HubSpot (IF_EMPTY);
 * our own `hey_agent_*` properties always mirror Hey! Agent (ALWAYS).
 */
export const DEFAULT_MAPPINGS: Mapping[] = [
  {
    localField: 'firstName',
    hubspotProperty: 'firstname',
    overwritePolicy: 'IF_EMPTY',
    enabled: true,
  },
  {
    localField: 'lastName',
    hubspotProperty: 'lastname',
    overwritePolicy: 'IF_EMPTY',
    enabled: true,
  },
  { localField: 'email', hubspotProperty: 'email', overwritePolicy: 'IF_EMPTY', enabled: true },
  { localField: 'phone', hubspotProperty: 'phone', overwritePolicy: 'IF_EMPTY', enabled: true },
  {
    localField: 'companyName',
    hubspotProperty: 'company',
    overwritePolicy: 'IF_EMPTY',
    enabled: true,
  },
  { localField: 'address', hubspotProperty: 'address', overwritePolicy: 'IF_EMPTY', enabled: true },
  { localField: 'city', hubspotProperty: 'city', overwritePolicy: 'IF_EMPTY', enabled: true },
  { localField: 'state', hubspotProperty: 'state', overwritePolicy: 'IF_EMPTY', enabled: true },
  { localField: 'postalCode', hubspotProperty: 'zip', overwritePolicy: 'IF_EMPTY', enabled: true },
  { localField: 'country', hubspotProperty: 'country', overwritePolicy: 'IF_EMPTY', enabled: true },
  {
    localField: 'source',
    hubspotProperty: 'hey_agent_lead_source',
    overwritePolicy: 'ALWAYS',
    enabled: true,
  },
  {
    localField: 'status',
    hubspotProperty: 'hey_agent_lead_status',
    overwritePolicy: 'ALWAYS',
    enabled: true,
  },
  {
    localField: 'assignedAgent',
    hubspotProperty: 'hey_agent_assigned_agent',
    overwritePolicy: 'ALWAYS',
    enabled: true,
  },
  {
    localField: 'territory',
    hubspotProperty: 'hey_agent_territory',
    overwritePolicy: 'ALWAYS',
    enabled: true,
  },
];

/** HubSpot internal property names: lower-case letters, digits and underscores. */
export const HUBSPOT_PROPERTY_NAME = /^[a-z][a-z0-9_]{0,99}$/;

/** Stored rows override the defaults field by field; fields with no row use the default. */
export function effectiveMappings(
  stored: {
    localField: string;
    hubspotProperty: string;
    overwritePolicy: OverwritePolicy;
    enabled: boolean;
  }[],
): Mapping[] {
  const byField = new Map(stored.map((r) => [r.localField, r]));
  return DEFAULT_MAPPINGS.map((d) => {
    const row = byField.get(d.localField);
    return row
      ? {
          localField: d.localField,
          hubspotProperty: row.hubspotProperty,
          overwritePolicy: row.overwritePolicy,
          enabled: row.enabled,
        }
      : d;
  });
}

export type LeadValues = Partial<Record<LocalField, string | null>>;

export interface BuiltProperties {
  /** Properties to send. */
  properties: Record<string, string>;
  /** Mapped properties whose current HubSpot value must be read before deciding (IF_EMPTY). */
  needsExisting: string[];
}

/**
 * Pure: turns a lead into HubSpot properties. Empty values are never sent, so a blank field in
 * Hey! Agent can never wipe data in HubSpot. For a contact that is being created every enabled
 * field goes out; for an existing contact the overwrite policy decides, using `existing` (the
 * contact's current values) for IF_EMPTY.
 */
export function buildProperties(
  values: LeadValues,
  mappings: Mapping[],
  mode: { create: true } | { create: false; existing?: Record<string, string | null | undefined> },
): BuiltProperties {
  const properties: Record<string, string> = {};
  const needsExisting: string[] = [];
  for (const m of mappings) {
    if (!m.enabled) continue;
    const value = values[m.localField];
    if (value === null || value === undefined || value === '') continue;
    if (mode.create) {
      properties[m.hubspotProperty] = value;
      continue;
    }
    if (m.overwritePolicy === 'NEVER') continue;
    if (m.overwritePolicy === 'IF_EMPTY') {
      if (mode.existing === undefined) {
        needsExisting.push(m.hubspotProperty);
        continue;
      }
      const current = mode.existing[m.hubspotProperty];
      if (current !== null && current !== undefined && current !== '') continue;
    }
    properties[m.hubspotProperty] = value;
  }
  return { properties, needsExisting };
}

/** Human-readable lead status for HubSpot, e.g. NOT_INTERESTED -> "Not interested". */
export function statusLabel(status: string): string {
  const s = status.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
