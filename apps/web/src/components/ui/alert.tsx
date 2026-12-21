import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

const alertVariants = cva('rounded-md border px-4 py-3 text-sm', {
  variants: {
    tone: {
      info: 'border-border bg-accent text-accent-foreground',
      success: 'border-transparent bg-success-soft text-success',
      danger: 'border-transparent bg-danger-soft text-danger',
    },
  },
  defaultVariants: { tone: 'info' },
});

/** Errors use role="alert" (announced immediately); other tones use role="status". */
export function Alert({
  className,
  tone,
  ...props
}: HTMLAttributes<HTMLDivElement> & VariantProps<typeof alertVariants>) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(alertVariants({ tone }), className)}
      {...props}
    />
  );
}
