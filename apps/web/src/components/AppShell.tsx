import { useQueryClient } from '@tanstack/react-query';
import {
  BarChart3,
  Building2,
  CalendarClock,
  ChevronDown,
  LayoutDashboard,
  Link2,
  LogOut,
  Map,
  Menu,
  Users,
  UserSearch,
} from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { api } from '../lib/api';
import type { Me, Membership } from '../lib/queries';
import { cn } from '../lib/utils';
import { Logo } from './Logo';
import { SkipLink } from './SkipLink';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Sheet, SheetContent, SheetTrigger } from './ui/sheet';

interface NavItem {
  label: string;
  to?: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
}

/** Items without `to` belong to later phases and render as disabled "Soon" entries. */
const NAV: NavItem[] = [
  { label: 'Dashboard', to: '/app', icon: LayoutDashboard },
  { label: 'Leads', to: '/app/leads', icon: UserSearch },
  { label: 'Follow-ups', to: '/app/follow-ups', icon: CalendarClock },
  { label: 'Territories', to: '/app/territories', icon: Map },
  { label: 'Reports', to: '/app/reports', icon: BarChart3 },
  { label: 'Agents', to: '/app/agents', icon: Users, adminOnly: true },
  { label: 'HubSpot', to: '/app/hubspot', icon: Link2, adminOnly: true },
];

function NavList({ role, onNavigate }: { role: Membership['role']; onNavigate?: () => void }) {
  const items = NAV.filter((i) => !i.adminOnly || role === 'COMPANY_ADMIN');
  return (
    <nav aria-label="Main">
      <ul className="flex flex-col gap-1">
        {items.map((item) => (
          <li key={item.label}>
            {item.to ? (
              <NavLink
                to={item.to}
                end={item.to === '/app'}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
                    isActive && 'bg-accent text-accent-foreground',
                  )
                }
              >
                <item.icon aria-hidden className="size-4" />
                {item.label}
              </NavLink>
            ) : (
              <span
                aria-disabled="true"
                className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground"
              >
                <item.icon aria-hidden className="size-4" />
                {item.label}
                <Badge className="ml-auto">Soon</Badge>
              </span>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function AppShell({ me, membership }: { me: Me; membership: Membership }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);

  async function signOut() {
    await api.post('/auth/logout').catch(() => undefined);
    queryClient.clear();
    navigate('/login');
  }

  async function switchWorkspace(tenantId: string) {
    await api.post('/me/active-tenant', { tenantId });
    await queryClient.invalidateQueries();
  }

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_1fr]">
      <SkipLink />
      <aside className="hidden border-r border-border bg-card p-4 lg:flex lg:flex-col lg:gap-6">
        <Logo to="/app" />
        <NavList role={membership.role} />
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="flex h-14 items-center gap-2 border-b border-border bg-card px-4">
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu">
                <Menu aria-hidden className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent title="Navigation">
              <div className="mb-6">
                <Logo to="/app" />
              </div>
              <NavList role={membership.role} onNavigate={() => setMenuOpen(false)} />
            </SheetContent>
          </Sheet>

          <div className="flex items-center gap-2 text-sm">
            <Building2 aria-hidden className="size-4 text-muted-foreground" />
            <span className="font-medium">{membership.tenant.name}</span>
            <Badge tone="info">
              {membership.role === 'COMPANY_ADMIN' ? 'Admin' : 'Field agent'}
            </Badge>
          </div>

          <div className="ml-auto">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={`Account menu for ${me.user.name}`}>
                  <span className="max-w-32 truncate">{me.user.name}</span>
                  <ChevronDown aria-hidden className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuLabel>{me.user.email}</DropdownMenuLabel>
                {me.memberships.length > 1 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
                    {me.memberships.map((m) => (
                      <DropdownMenuItem
                        key={m.tenant.id}
                        onSelect={() => void switchWorkspace(m.tenant.id)}
                      >
                        {m.tenant.name}
                        {m.tenant.id === membership.tenant.id && (
                          <span className="ml-auto text-xs text-muted-foreground">Current</span>
                        )}
                      </DropdownMenuItem>
                    ))}
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void signOut()}>
                  <LogOut aria-hidden className="size-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main id="main" tabIndex={-1} className="flex-1 p-4 focus:outline-none sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
