import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client';

export type Database = PrismaClient;

/**
 * Creates a Prisma client. The application must pass the restricted role's URL
 * (APP_DATABASE_URL), never the owner URL, or row-level security is bypassed.
 */
export function createDatabase(
  connectionString: string,
  options: { poolMax?: number } = {},
): Database {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString,
      ...(options.poolMax ? { max: options.poolMax } : {}),
    }),
  });
}
