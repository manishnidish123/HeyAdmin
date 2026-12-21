import { registerSchema } from '@hey-agent/shared';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AuthLayout } from '../components/AuthLayout';
import { Alert } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { Field } from '../components/ui/field';
import { api, ApiError } from '../lib/api';
import { validate, type FieldErrors } from '../lib/forms';

export function RegisterPage() {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const result = validate(registerSchema, {
      companyName: form.get('companyName'),
      name: form.get('name'),
      email: form.get('email'),
      password: form.get('password'),
    });
    setFormError(null);
    setErrors(result.errors ?? {});
    if (!result.data) return;
    setBusy(true);
    try {
      await api.post('/auth/register', result.data);
      setSentTo(result.data.email);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <AuthLayout title="Check your email" footer={<Link to="/login">Back to sign in</Link>}>
        <Alert tone="success">
          If the details are valid, we have sent a verification link to <strong>{sentTo}</strong>.
          Open it to activate your account. The link expires in 24 hours.
        </Alert>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your company account"
      description="Set up your workspace in a minute."
      footer={
        <>
          Already have an account?{' '}
          <Link className="text-primary underline" to="/login">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <Field
          label="Company name"
          name="companyName"
          autoComplete="organization"
          error={errors.companyName}
          required
        />
        <Field label="Your name" name="name" autoComplete="name" error={errors.name} required />
        <Field
          label="Work email"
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
          autoComplete="new-password"
          hint="At least 12 characters. A few random words make a strong password."
          error={errors.password}
          required
        />
        <Button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create account'}
        </Button>
      </form>
    </AuthLayout>
  );
}
