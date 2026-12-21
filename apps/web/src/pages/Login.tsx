import { useQueryClient } from '@tanstack/react-query';
import { loginSchema } from '@hey-agent/shared';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthLayout } from '../components/AuthLayout';
import { Alert } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { Field } from '../components/ui/field';
import { api, ApiError } from '../lib/api';
import { validate, type FieldErrors } from '../lib/forms';
import { safeNext } from '../lib/safe-redirect';

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const result = validate(loginSchema, {
      email: form.get('email'),
      password: form.get('password'),
    });
    setFormError(null);
    setErrors(result.errors ?? {});
    if (!result.data) return;
    setBusy(true);
    try {
      await api.post('/auth/login', result.data);
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      navigate(safeNext(params.get('next')));
    } catch (err) {
      setFormError(
        err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED'
          ? 'Please verify your email first. Check your inbox for the verification link.'
          : err instanceof ApiError
            ? err.message
            : 'Something went wrong',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Sign in"
      description="Welcome back."
      footer={
        <>
          New to Hey! Agent?{' '}
          <Link className="text-primary underline" to="/register">
            Create a company account
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          error={errors.email}
          required
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          error={errors.password}
          required
        />
        <Button type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <Link className="text-center text-sm text-primary underline" to="/forgot-password">
          Forgot your password?
        </Link>
      </form>
    </AuthLayout>
  );
}
