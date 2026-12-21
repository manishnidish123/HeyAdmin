import { acceptInvitationSchema } from '@hey-agent/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthLayout } from '../components/AuthLayout';
import { Alert } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { Field } from '../components/ui/field';
import { api, ApiError } from '../lib/api';
import { validate, type FieldErrors } from '../lib/forms';
import { useMe, type InvitationPreview } from '../lib/queries';

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

export function AcceptInvitationPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [created, setCreated] = useState(false);

  const preview = useQuery({
    queryKey: ['invitation', token],
    queryFn: () =>
      api.get<InvitationPreview>(`/auth/invitation?token=${encodeURIComponent(token)}`),
    enabled: token.length > 0,
    retry: false,
  });

  const createAccount = useMutation({
    mutationFn: (body: unknown) => api.post('/auth/accept-invitation', body),
    onSuccess: () => setCreated(true),
  });
  const joinAsSignedIn = useMutation({
    mutationFn: () => api.post('/me/accept-invitation', { token }),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      navigate('/app');
    },
  });

  if (!token || preview.isError)
    return (
      <AuthLayout title="Invitation">
        <Alert tone="danger">
          {preview.isError && !(preview.error instanceof ApiError && preview.error.status === 400)
            ? 'We could not check this invitation. Please try again.'
            : 'This invitation is invalid or has expired. Ask your admin to send a new one.'}
        </Alert>
        <Button asChild variant="outline">
          <Link to="/login">Go to sign in</Link>
        </Button>
      </AuthLayout>
    );

  if (preview.isPending)
    return (
      <AuthLayout title="Invitation">
        <p role="status">Checking your invitation…</p>
      </AuthLayout>
    );

  const inv = preview.data;

  if (created)
    return (
      <AuthLayout title="You're in">
        <Alert tone="success">Your account is ready and you have joined {inv.companyName}.</Alert>
        <Button asChild>
          <Link to="/login">Sign in</Link>
        </Button>
      </AuthLayout>
    );

  const heading = `Join ${inv.companyName}`;
  const intro = `You have been invited as ${inv.role === 'COMPANY_ADMIN' ? 'an admin' : 'a field agent'} (${inv.email}).`;

  if (inv.hasAccount) {
    const signedInAsInvitee = me?.user.email === inv.email;
    return (
      <AuthLayout title={heading} description={intro}>
        {joinAsSignedIn.isError && <Alert tone="danger">{messageOf(joinAsSignedIn.error)}</Alert>}
        {signedInAsInvitee ? (
          <Button onClick={() => joinAsSignedIn.mutate()} disabled={joinAsSignedIn.isPending}>
            {joinAsSignedIn.isPending ? 'Joining…' : `Join ${inv.companyName}`}
          </Button>
        ) : (
          <>
            <Alert>
              {me
                ? `You are signed in as ${me.user.email}. Sign out and sign in as ${inv.email} to accept.`
                : `An account already exists for ${inv.email}. Sign in to accept this invitation.`}
            </Alert>
            {!me && (
              <Button asChild>
                <Link to={`/login?next=${encodeURIComponent(`/accept-invitation?token=${token}`)}`}>
                  Sign in to accept
                </Link>
              </Button>
            )}
          </>
        )}
      </AuthLayout>
    );
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const result = validate(acceptInvitationSchema, {
      token,
      name: form.get('name'),
      password: form.get('password'),
    });
    setErrors(result.errors ?? {});
    if (result.data) createAccount.mutate(result.data);
  }

  return (
    <AuthLayout title={heading} description={intro}>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {createAccount.isError && <Alert tone="danger">{messageOf(createAccount.error)}</Alert>}
        <Field label="Your name" name="name" autoComplete="name" error={errors.name} required />
        <Field
          label="Choose a password"
          name="password"
          type="password"
          autoComplete="new-password"
          hint="At least 12 characters."
          error={errors.password}
          required
        />
        <Button type="submit" disabled={createAccount.isPending}>
          {createAccount.isPending ? 'Creating…' : 'Create account and join'}
        </Button>
      </form>
    </AuthLayout>
  );
}
