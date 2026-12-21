import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';

export const Sheet = Dialog.Root;
export const SheetTrigger = Dialog.Trigger;
export const SheetClose = Dialog.Close;

/** Slide-in panel from the left (mobile navigation). Radix handles focus trap and Escape. */
export function SheetContent({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-40 bg-foreground/40" />
      <Dialog.Content className="fixed inset-y-0 left-0 z-50 w-72 border-r border-border bg-card p-4 shadow-xl focus:outline-none">
        <Dialog.Title className="sr-only">{title}</Dialog.Title>
        <Dialog.Description className="sr-only">Main navigation</Dialog.Description>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  );
}
