import { MapPin } from 'lucide-react';
import { Link } from 'react-router';

export function Logo({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="inline-flex items-center gap-2 font-semibold">
      <span className="grid size-8 place-items-center rounded-md bg-primary text-primary-foreground">
        <MapPin aria-hidden className="size-4" />
      </span>
      <span>Hey! Agent</span>
    </Link>
  );
}
