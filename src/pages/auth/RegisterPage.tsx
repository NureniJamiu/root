import React, { useRef, useState } from 'react';
import { useRouter } from '../../routing';
import { useAuth } from '../../auth';
import { AuthLayout } from './AuthLayout';
import { Button } from '../../ui';
import { authClient } from '../../lib/auth-client';

export function RegisterPage(): JSX.Element {
  const { navigate } = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');

  const [error, setError] = useState<string | null>(null);
  // `/invite?token=…` passes the invitation path so a new account resumes it.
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
      const { error: signUpError } = await authClient.signUp.email({
        email,
        password,
        name,
      });
      if (signUpError) throw new Error(signUpError.message ?? 'Registration failed');
      await signIn(email, password);
      window.location.href = destination;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout title="Create Account" subtitle="Start organizing your ideas and creative projects">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div>
          <label className="block text-[12px] font-sans font-medium text-muted mb-1.5">
            Full Name
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Alex Morgan"
            className="w-full text-sm bg-panel text-ink placeholder:text-faint border border-rule-2 px-3 py-2 rounded-[6px] focus:border-ink-strong outline-none font-sans"
          />
        </div>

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
          <label className="block text-[12px] font-sans font-medium text-muted mb-1.5">
            Password
          </label>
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
          Create Account
        </Button>

        <p className="text-center text-[11px] leading-[16px] font-sans text-muted m-0" data-testid="register-legal">
          By creating an account you agree to the{' '}
          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              navigate('/terms');
              window.scrollTo(0, 0);
            }}
            className="text-topic hover:underline"
          >
            Terms of Service
          </a>{' '}
          and acknowledge the{' '}
          <a
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              navigate('/privacy');
              window.scrollTo(0, 0);
            }}
            className="text-topic hover:underline"
          >
            Privacy Policy
          </a>
          .
        </p>

        <div className="text-center pt-2 border-t border-sunken">
          <span className="text-[12.5px] font-sans text-muted">Already registered? </span>
          <button
            type="button"
            onClick={() => navigate('/auth/login')}
            className="text-[12.5px] font-sans font-medium text-topic hover:underline ml-1 cursor-pointer"
          >
            Sign in
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}
