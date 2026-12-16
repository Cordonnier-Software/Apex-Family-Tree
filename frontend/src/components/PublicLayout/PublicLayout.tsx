import { useEffect, type ReactNode } from 'react';
import { Link, useLocation, useNavigationType } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext.js';
import { usePublicTree } from '@/hooks/usePublicTree';
import type { PublicTreeInfo } from '@/types/publicTree';
import styles from './PublicLayout.module.css';

/** As in index.html, for the members' pages, which do not set one. */
const APP_TITLE = 'Apex Family Tree';

interface PublicLayoutProps {
  /** Put before the site's name in the browser tab. */
  pageTitle?: string;
  children: (info: PublicTreeInfo) => ReactNode;
  /** Shown above the note in the side column. */
  aside?: ReactNode;
}

/** The frame around the pages anyone can read without signing in (#95). */
export default function PublicLayout({ pageTitle, children, aside }: PublicLayoutProps) {
  const { isAuthenticated, isLoading } = useAuth();
  const info = usePublicTree<PublicTreeInfo>('');
  const title = info.data?.title;

  // A link starts at the top of the next page; Back returns to where you were.
  const location = useLocation();
  const navigation = useNavigationType();
  useEffect(() => {
    if (navigation !== 'POP') window.scrollTo(0, 0);
  }, [location.key, navigation]);

  useEffect(() => {
    if (!title) return;
    document.title = pageTitle ? `${pageTitle} · ${title}` : title;
    // Not whatever was there before: the server may have sent this page with its own title.
    return () => { document.title = APP_TITLE; };
  }, [title, pageTitle]);

  if (info.status === 'loading' && !info.data) return <div className={styles.page} aria-busy="true" />;

  if (!info.data) {
    return (
      <div className={styles.page}>
        <main className={styles.closed}>
          <h1>{info.status === 'error' ? 'This page could not be loaded' : 'There is nothing public here'}</h1>
          <p>{info.status === 'error' ? info.message : 'This family tree is only open to members.'}</p>
          <Link to="/login">Sign in</Link>
        </main>
      </div>
    );
  }

  const { years, enabled, account_requests: accountRequests } = info.data;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link to="/public" className={styles.brand}>
            <strong>{title}</strong>
            <span>Public records</span>
          </Link>
          {!isLoading && (
            <nav className={styles.nav} aria-label="Account">
              {isAuthenticated ? (
                <Link to="/" className={styles.signIn}>Open the full tree</Link>
              ) : (
                <>
                  {accountRequests && <Link to="/signup">Request an account</Link>}
                  <Link to="/login" className={styles.signIn}>Sign in</Link>
                </>
              )}
            </nav>
          )}
        </div>
      </header>

      {!enabled && (
        <p className={styles.preview} role="status">
          Preview. The public tree is switched off, so only admins can see this page.
        </p>
      )}

      <div className={styles.columns}>
        <main className={styles.main}>{children(info.data)}</main>
        <aside className={styles.aside}>
          {aside}
          {/* The same words on every page. Wording that changed with the person
              would say something about them. */}
          <section className={styles.note}>
            <h2>About this tree</h2>
            <p>
              This public tree only shows records over {years} years old. Approved members can see
              more.
            </p>
            {!isAuthenticated && accountRequests && (
              <Link to="/signup" className={styles.request}>Request an account</Link>
            )}
          </section>
        </aside>
      </div>

      <footer className={styles.footer}>Powered by Apex Family Tree</footer>
    </div>
  );
}
