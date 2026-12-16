import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext.js';
import styles from './LoginPage.module.css';
import { safeRedirectPath } from '@/utils/safeRedirect';

export default function LoginPage() {
  const { login, isAuthenticated, isLoading, needsSetup } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // #88: whether to offer "request an account" rather than only an invite code.
  const [requestsOpen, setRequestsOpen] = useState(false);
  // #95: there is a public tree, and the admin wants it offered here.
  const [publicTree, setPublicTree] = useState(false);

  useEffect(() => {
    fetch('/api/auth/registration')
      .then((res) => (res.ok ? res.json() : { selfRegistration: false }))
      .then((data: { selfRegistration?: boolean; publicTree?: boolean }) => {
        setRequestsOpen(Boolean(data.selfRegistration));
        setPublicTree(Boolean(data.publicTree));
      })
      .catch(() => setRequestsOpen(false));
  }, []);

  if (isLoading) return null;
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (isAuthenticated) return <Navigate to="/" replace />;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (!email.trim() || !password) {
      setError('Email and password are required.');
      return;
    }

    setSubmitting(true);
    try {
      await login(email.trim(), password);
      // startsWith('/') also admits //evil.com and /\evil.com, both of which
      // leave the site — see safeRedirectPath.
      navigate(safeRedirectPath(searchParams.get('redirect'), window.location.origin), {
        replace: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.wrapper}>
      <div className={styles.card}>
        <div className={styles.logo}>🌳</div>
        <h1 className={styles.title}>Apex Family Tree</h1>

        <form className={styles.form} onSubmit={handleSubmit}>
          <div className={styles.field}>
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              autoFocus
              required
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Your password"
              autoComplete="current-password"
              required
            />
          </div>

          {error && <div className={styles.error}>{error}</div>}

          <button type="submit" className={styles.submitBtn} disabled={submitting}>
            {submitting ? 'Signing in…' : 'Sign In'}
          </button>
        </form>

        <div className={styles.footer}>
          <Link to="/forgot-password">Forgot password?</Link>
          {/* Without a code this goes nowhere, but someone holding one needs a
              way in that is not a link an admin has to send them. */}
          <Link to="/signup">{requestsOpen ? 'Need an account? Request one' : 'Have an invite code?'}</Link>
        </div>

        {publicTree && (
          <div className={styles.publicTree}>
            <Link to="/public">Browse the public family tree</Link>
          </div>
        )}
      </div>
    </div>
  );
}
