import type { ReactNode } from 'react';
import { Logo } from './Logo';
import { Card, CardContent, CardDescription, CardHeader } from './ui/card';

export function AuthLayout({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4 py-10">
      <Logo />
      <main id="main" className="w-full max-w-md">
        <Card>
          <CardHeader>
            <h1 className="text-xl font-semibold">{title}</h1>
            {description && <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">{children}</CardContent>
        </Card>
        {footer && <p className="mt-4 text-center text-sm text-muted-foreground">{footer}</p>}
      </main>
    </div>
  );
}
