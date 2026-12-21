import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

/** Decorative loading placeholder; the parent region carries aria-busy. */
export const Skeleton = ({ className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div aria-hidden className={cn('animate-pulse rounded-md bg-muted', className)} {...props} />
);
