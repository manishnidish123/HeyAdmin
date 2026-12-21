import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AuthLayout } from '../components/AuthLayout';
import { Alert } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { api, ApiError } from '../lib/api';

type State = { kind: 'working' } | { kind: 'ok' } | { kind: 'error'; message: string };

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const [state, setState] = useState<State>(
    token
      ? { kind: 'working' }
      : { kind: 'error', message: 'This verification link is incomplete.' },
  );
  // Tokens are single-use: guard against React StrictMode running the effect twice.
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    api
      .post('/auth/verify-email', { token })
      .then(() => setState({ kind: 'ok' }))
      .catch((err: unknown) =>
        setState({
          kind: 'error',
          message:
            err instanceof ApiError ? err.message : 'We could not verify your email. Try again.',
        }),
      );
  }, [token]);

  return (
    <AuthLayout title="Verify your email">
      {state.kind === 'working' && <p role="status">Verifying…</p>}
      {state.kind === 'ok' && (
        <>
          <Alert tone="success">Your email is verified. You can sign in now.</Alert>
          <Button asChild>
            <Link to="/login">Continue to sign in</Link>
          </Button>
        </>
      )}
      {state.kind === 'error' && (
        <>
          <Alert tone="danger">{state.message}</Alert>
          <Button asChild variant="outline">
            <Link to="/register">Back to sign up</Link>
          </Button>
        </>
      )}
    </AuthLayout>
  );
}
