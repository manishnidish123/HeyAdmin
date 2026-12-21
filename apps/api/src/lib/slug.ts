import { randomBytes } from 'node:crypto';

/** URL-safe slug from a company name. Falls back to "company" for names with no latin letters. */
export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'company';
}

export const withRandomSuffix = (slug: string): string =>
  `${slug}-${randomBytes(3).toString('hex')}`;
