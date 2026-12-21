import { ClipboardList, Map, RefreshCw, ShieldCheck, UserSearch, Users } from 'lucide-react';
import { Link } from 'react-router';
import { Logo } from '../components/Logo';
import { SkipLink } from '../components/SkipLink';
import { Button } from '../components/ui/button';
import { useMe } from '../lib/queries';

const FEATURES = [
  {
    icon: Map,
    title: 'Territories',
    text: 'Divide your market into territories and assign each one to the right agent.',
  },
  {
    icon: UserSearch,
    title: 'Lead capture',
    text: 'Agents log leads and visits in the field, with duplicate detection built in.',
  },
  {
    icon: RefreshCw,
    title: 'HubSpot sync',
    text: 'Leads become HubSpot contacts automatically, with retries and no duplicates.',
  },
  {
    icon: Users,
    title: 'Team management',
    text: 'Invite agents, control who sees what, and keep every company fully separate.',
  },
  {
    icon: ClipboardList,
    title: 'Visit tracking',
    text: 'Record outcomes and schedule follow-ups so nothing slips through.',
  },
  {
    icon: ShieldCheck,
    title: 'Built for security',
    text: 'Strict per-company data isolation and encrypted HubSpot connections.',
  },
];

export function LandingPage() {
  const { data: me } = useMe();
  const signedIn = Boolean(me);
  return (
    <>
      <SkipLink />
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
        <Logo />
        <nav aria-label="Account" className="flex items-center gap-2">
          {signedIn ? (
            <Button asChild size="sm">
              <Link to="/app">Open dashboard</Link>
            </Button>
          ) : (
            <>
              <Button asChild variant="ghost" size="sm">
                <Link to="/login">Sign in</Link>
              </Button>
              <Button asChild size="sm">
                <Link to="/register">Get started</Link>
              </Button>
            </>
          )}
        </nav>
      </header>

      <main id="main" tabIndex={-1} className="focus:outline-none">
        <section className="mx-auto max-w-4xl px-4 py-16 text-center sm:py-24">
          <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
            Your field team. Your territories. Your leads. All connected.
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-muted-foreground">
            Hey! Agent helps field sales teams capture leads on the road and keeps HubSpot up to
            date without the copy-paste.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Button asChild size="lg">
              <Link to={signedIn ? '/app' : '/register'}>
                {signedIn ? 'Open dashboard' : 'Create your company account'}
              </Link>
            </Button>
          </div>
        </section>

        <section aria-labelledby="features" className="mx-auto max-w-6xl px-4 pb-20">
          <h2 id="features" className="mb-8 text-center text-2xl font-semibold">
            Everything a field team needs
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <li key={f.title} className="rounded-lg border border-border bg-card p-5">
                <span className="mb-3 grid size-10 place-items-center rounded-md bg-accent text-accent-foreground">
                  <f.icon aria-hidden className="size-5" />
                </span>
                <h3 className="font-semibold">{f.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{f.text}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t border-border py-6 text-center text-sm text-muted-foreground">
        © {new Date().getFullYear()} Hey! Agent
      </footer>
    </>
  );
}
