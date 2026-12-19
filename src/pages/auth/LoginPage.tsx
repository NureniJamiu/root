import React, { useRef, useState } from 'react';
import { useRouter } from '../../routing';
import { useAuth } from '../../auth';
import { AuthLayout } from './AuthLayout';
import { Button } from '../../ui';

export function LoginPage(): JSX.Element {
  const { navigate } = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [error, setError] = useState<string | null>(null);
  // `/invite?token=…` passes the invitation path so signing in resumes it.
  const next = new URLSearchParams(window.location.search).get('next');
  const destination = next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Blocks a second submit (a double click or Enter) before the button re-renders as disabled.
  const submitting = useRef(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      const result = await signIn(email, password);
      if (result.requiresTwoFactor) {
        navigate(`/auth/two-factor?next=${encodeURIComponent(destination)}`);
        submitting.current = false;
        setIsSubmitting(false);
        return;
      }
      // Stays busy until the destination loads.
      window.location.href = destination;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout title="Sign In" subtitle="Sign in to access your projects and ideas">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div>
          <label className="block text-[12px] font-sans font-medium text-muted mb-1.5">
            Email Address
          </label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full text-sm bg-panel text-ink placeholder:text-faint border border-rule-2 px-3 py-2 rounded-[6px] focus:border-ink-strong outline-none font-sans"
          />
        </div>

        <div>
          <div className="flex justify-between items-center mb-1.5">
            <label className="block text-[12px] font-sans font-medium text-muted">Password</label>
            <button
              type="button"
              onClick={() => navigate('/auth/forgot-password')}
              className="text-[12px] font-sans font-medium text-topic hover:underline cursor-pointer"
            >
              Forgot?
            </button>
          </div>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="w-full text-sm bg-panel text-ink placeholder:text-faint border border-rule-2 px-3 py-2 rounded-[6px] focus:border-ink-strong outline-none font-sans"
          />
        </div>

        {error && (
          <p className="text-[12px] text-danger font-sans">{error}</p>
        )}

        <Button
          type="submit"
          variant="primary"
          size="md"
          loading={isSubmitting}
          className="mt-2 w-full"
        >
          Sign In
        </Button>

        <div className="text-center pt-2 border-t border-sunken">
          <span className="text-[12.5px] font-sans text-muted">Need an account? </span>
          <button
            type="button"
            onClick={() => navigate('/auth/register')}
            className="text-[12.5px] font-sans font-medium text-topic hover:underline ml-1 cursor-pointer"
          >
            Create one
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}
