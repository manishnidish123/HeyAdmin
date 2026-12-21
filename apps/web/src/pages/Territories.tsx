import { MapPin, Plus } from 'lucide-react';
import { Link } from 'react-router';
import { TerritoryFormDialog } from '../components/TerritoryFormDialog';
import { Alert } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { Skeleton } from '../components/ui/skeleton';
import { useTerritories, type Membership } from '../lib/queries';

export function formatArea(t: { radiusM: number | null }) {
  if (t.radiusM === null) return 'No map area';
  return t.radiusM >= 1000 ? `${(t.radiusM / 1000).toFixed(1)} km radius` : `${t.radiusM} m radius`;
}

export function TerritoriesPage({ membership }: { membership: Membership }) {
  const tenantId = membership.tenant.id;
  const isAdmin = membership.role === 'COMPANY_ADMIN';
  const { data, isPending, isError, refetch } = useTerritories(tenantId);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Territories</h1>
          <p className="text-sm text-muted-foreground">
            {isAdmin
              ? 'Divide your market and assign each territory to your agents.'
              : 'The territories you are assigned to.'}
          </p>
        </div>
        {isAdmin && (
          <TerritoryFormDialog
            tenantId={tenantId}
            trigger={
              <Button>
                <Plus aria-hidden className="size-4" /> New territory
              </Button>
            }
          />
        )}
      </div>

      {isPending && (
        <div
          aria-busy="true"
          aria-label="Loading territories"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
        >
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      )}
      {isError && (
        <Alert tone="danger">
          We could not load territories.{' '}
          <button className="underline" onClick={() => void refetch()}>
            Try again
          </button>
        </Alert>
      )}

      {data && data.territories.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {isAdmin
              ? 'No territories yet. Create your first one to start organising your team.'
              : 'You have not been assigned to a territory yet. Ask your admin.'}
          </CardContent>
        </Card>
      )}

      {data && data.territories.length > 0 && (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data.territories.map((t) => (
            <li key={t.id}>
              <Card className="relative h-full transition-colors hover:bg-muted">
                <CardContent className="flex h-full flex-col gap-2 p-5">
                  <h2 className="flex items-center gap-2 font-semibold">
                    <MapPin aria-hidden className="size-4 text-muted-foreground" />
                    <Link
                      to={`/app/territories/${t.id}`}
                      className="after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {t.name}
                    </Link>
                  </h2>
                  {t.description && (
                    <p className="line-clamp-2 text-sm text-muted-foreground">{t.description}</p>
                  )}
                  <p className="mt-auto text-xs text-muted-foreground">
                    {formatArea(t)}
                    {isAdmin && ` · ${t.agentCount} agent${t.agentCount === 1 ? '' : 's'}`}
                  </p>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
