import { Link } from 'react-router';
import { AuthLayout } from '../components/AuthLayout';
import { Button } from '../components/ui/button';

export function NotFoundPage() {
  return (
    <AuthLayout title="Page not found" description="The page you are looking for does not exist.">
      <Button asChild variant="outline">
        <Link to="/">Go to the home page</Link>
      </Button>
    </AuthLayout>
  );
}
