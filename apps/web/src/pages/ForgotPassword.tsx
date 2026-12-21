import { forgotPasswordSchema } from '@hey-agent/shared';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AuthLayout } from '../components/AuthLayout';
import { Alert } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { Field } from '../components/ui/field';
import { api, ApiError } from '../lib/api';
import { validate, type FieldErrors } from '../lib/forms';

export function ForgotPasswordPage() {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const result = validate(forgotPasswordSchema, {
      email: new FormData(e.currentTarget).get('email'),
    });
    setFormError(null);
    setErrors(result.errors ?? {});
    if (!result.data) return;
    setBusy(true);
    try {
      await api.post('/auth/forgot-password', result.data);
      setDone(true);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Reset your password"
      description="We will email you a link if an account exists for this address."
      footer={<Link to="/login">Back to sign in</Link>}
    >
      {done ? (
        <Alert tone="success">
          If an account exists for that email, a reset link is on its way. It expires in 1 hour.
        </Alert>
      ) : (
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
          <Button type="submit" disabled={busy}>
            {busy ? 'Sending…' : 'Send reset link'}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
