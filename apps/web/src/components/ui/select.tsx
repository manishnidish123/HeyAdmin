import { useId, type SelectHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

/** Native select (best mobile and screen-reader behaviour) with a visible label. */
export function SelectField({
  label,
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        className={cn(
          'h-10 w-full rounded-md border border-border bg-card px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
          className,
        )}
        {...props}
      >
        {children}
      </select>
    </div>
  );
}
