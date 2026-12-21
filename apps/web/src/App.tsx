import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AuthLayout } from './components/AuthLayout';
import { Alert } from './components/ui/alert';
import { Skeleton } from './components/ui/skeleton';
import { useMe, type Membership } from './lib/queries';
import { AcceptInvitationPage } from './pages/AcceptInvitation';
import { ForgotPasswordPage } from './pages/ForgotPassword';
import { LandingPage } from './pages/Landing';
import { LoginPage } from './pages/Login';
import { NotFoundPage } from './pages/NotFound';
import { RegisterPage } from './pages/Register';
import { ResetPasswordPage } from './pages/ResetPassword';
import { VerifyEmailPage } from './pages/VerifyEmail';

// The signed-in app is split into its own chunk: marketing and auth pages stay small.
const AppShell = lazy(() => import('./components/AppShell').then((m) => ({ default: m.AppShell })));
const AgentsPage = lazy(() => import('./pages/Agents').then((m) => ({ default: m.AgentsPage })));
const TerritoriesPage = lazy(() =>
  import('./pages/Territories').then((m) => ({ default: m.TerritoriesPage })),
);
const TerritoryDetailPage = lazy(() =>
  import('./pages/TerritoryDetail').then((m) => ({ default: m.TerritoryDetailPage })),
);
const LeadsPage = lazy(() => import('./pages/Leads').then((m) => ({ default: m.LeadsPage })));
const LeadNewPage = lazy(() =>
  import('./pages/LeadEditor').then((m) => ({ default: m.LeadNewPage })),
);
const LeadEditPage = lazy(() =>
  import('./pages/LeadEditor').then((m) => ({ default: m.LeadEditPage })),
);
const LeadDetailPage = lazy(() =>
  import('./pages/LeadDetail').then((m) => ({ default: m.LeadDetailPage })),
);
const FollowUpsPage = lazy(() =>
  import('./pages/FollowUps').then((m) => ({ default: m.FollowUpsPage })),
);
const HubSpotPage = lazy(() => import('./pages/HubSpot').then((m) => ({ default: m.HubSpotPage })));
const ReportsPage = lazy(() => import('./pages/Reports').then((m) => ({ default: m.ReportsPage })));
const DashboardPage = lazy(() =>
  import('./pages/Dashboard').then((m) => ({ default: m.DashboardPage })),
);

/** Everything under /app requires a session and an active workspace membership. */
function ProtectedApp() {
  const { data: me, isPending, isError } = useMe();
  const location = useLocation();
  if (isPending)
    return (
      <div aria-busy="true" aria-label="Loading" className="p-8">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  if (isError)
    return (
      <AuthLayout title="Something went wrong">
        <Alert tone="danger">We could not reach the server. Please try again.</Alert>
      </AuthLayout>
    );
  if (!me) {
    // Keep deep links (including a HubSpot claim fragment) across sign-in.
    const target = `${location.pathname}${location.search}${location.hash}`;
    const next = target === '/app' ? '' : `?next=${encodeURIComponent(target)}`;
    return <Navigate to={`/login${next}`} replace />;
  }

  // Prefer the session's active workspace; fall back to the first membership.
  const membership =
    me.memberships.find((m) => m.tenant.id === me.activeTenantId) ?? me.memberships[0];
  if (!membership)
    return (
      <AuthLayout title="No workspace">
        <Alert tone="info">Your account is not a member of any workspace yet.</Alert>
      </AuthLayout>
    );

  return (
    <Suspense fallback={<Skeleton aria-busy="true" className="m-8 h-8 w-48" />}>
      <AppShell me={me} membership={membership} />
    </Suspense>
  );
}

function useActiveMembership() {
  const { data: me } = useMe();
  return me
    ? (me.memberships.find((m) => m.tenant.id === me.activeTenantId) ?? me.memberships[0])
    : undefined;
}

function DashboardRoute() {
  const membership = useActiveMembership();
  return membership ? (
    <Suspense fallback={<Skeleton aria-busy="true" className="h-8 w-64" />}>
      <DashboardPage membership={membership} />
    </Suspense>
  ) : null;
}

function MembershipRoute({
  page: Page,
}: {
  page: React.ComponentType<{ membership: Membership }>;
}) {
  const membership = useActiveMembership();
  return membership ? (
    <Suspense fallback={<Skeleton aria-busy="true" className="h-8 w-64" />}>
      <Page membership={membership} />
    </Suspense>
  ) : null;
}

/** Admin-only page. The API enforces this too; redirecting is just the friendly path. */
function AgentsRoute() {
  const membership = useActiveMembership();
  if (!membership) return null;
  if (membership.role !== 'COMPANY_ADMIN') return <Navigate to="/app" replace />;
  return (
    <Suspense fallback={<Skeleton aria-busy="true" className="h-8 w-64" />}>
      <AgentsPage membership={membership} />
    </Suspense>
  );
}

function HubSpotRoute() {
  const membership = useActiveMembership();
  if (!membership) return null;
  if (membership.role !== 'COMPANY_ADMIN') return <Navigate to="/app" replace />;
  return (
    <Suspense fallback={<Skeleton aria-busy="true" className="h-8 w-64" />}>
      <HubSpotPage membership={membership} />
    </Suspense>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/app" element={<ProtectedApp />}>
        <Route index element={<DashboardRoute />} />
        <Route path="agents" element={<AgentsRoute />} />
        <Route path="hubspot" element={<HubSpotRoute />} />
        <Route path="leads" element={<MembershipRoute page={LeadsPage} />} />
        <Route path="leads/new" element={<MembershipRoute page={LeadNewPage} />} />
        <Route path="leads/:id" element={<MembershipRoute page={LeadDetailPage} />} />
        <Route path="leads/:id/edit" element={<MembershipRoute page={LeadEditPage} />} />
        <Route path="reports" element={<MembershipRoute page={ReportsPage} />} />
        <Route path="follow-ups" element={<MembershipRoute page={FollowUpsPage} />} />
        <Route path="territories" element={<MembershipRoute page={TerritoriesPage} />} />
        <Route path="territories/:id" element={<MembershipRoute page={TerritoryDetailPage} />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
