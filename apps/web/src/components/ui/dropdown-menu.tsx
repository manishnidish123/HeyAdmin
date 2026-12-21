import * as Primitive from '@radix-ui/react-dropdown-menu';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';

export const DropdownMenu = Primitive.Root;
export const DropdownMenuTrigger = Primitive.Trigger;
export const DropdownMenuLabel = ({ className, ...p }: ComponentProps<typeof Primitive.Label>) => (
  <Primitive.Label className={cn('px-2 py-1.5 text-xs text-muted-foreground', className)} {...p} />
);
export const DropdownMenuSeparator = ({
  className,
  ...p
}: ComponentProps<typeof Primitive.Separator>) => (
  <Primitive.Separator className={cn('-mx-1 my-1 h-px bg-border', className)} {...p} />
);
export const DropdownMenuItem = ({ className, ...p }: ComponentProps<typeof Primitive.Item>) => (
  <Primitive.Item
    className={cn(
      'flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-muted',
      className,
    )}
    {...p}
  />
);
export const DropdownMenuContent = ({
  className,
  ...p
}: ComponentProps<typeof Primitive.Content>) => (
  <Primitive.Portal>
    <Primitive.Content
      align="end"
      sideOffset={6}
      className={cn(
        'z-50 min-w-56 rounded-md border border-border bg-card p-1 shadow-lg',
        className,
      )}
      {...p}
    />
  </Primitive.Portal>
);
