import { ReactNode, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { CloseIcon, MenuIcon, PortalEmblemIcon, ShieldCheckIcon } from '../ui/Icons';

interface PortalLayoutProps {
  children: ReactNode;
}

export function PortalLayout({ children }: PortalLayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const closeMenu = () => setMobileMenuOpen(false);

  return (
    <div className="portal-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <div className="portal-utility-bar">
        <div className="portal-container utility-inner">
          <span>National Examination &amp; Candidate Services Portal</span>
          <span className="utility-security">
            <ShieldCheckIcon className="icon-xs" />
            HttpOnly Cookie Session · Local Environment
          </span>
        </div>
      </div>

      <header className="portal-header">
        <div className="portal-container header-inner">
          <Link to="/" className="brand-link" onClick={closeMenu}>
            <span className="brand-emblem" aria-hidden="true">
              <PortalEmblemIcon className="icon-md" />
            </span>
            <div>
              <span className="brand-title">ParikshaHub</span>
              <span className="brand-subtitle">National Examination Portal</span>
            </div>
          </Link>

          <button
            type="button"
            className="mobile-nav-toggle"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            aria-controls="portal-primary-nav"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
          >
            {mobileMenuOpen ? <CloseIcon /> : <MenuIcon />}
          </button>

          <div
            id="portal-primary-nav"
            className={`header-nav-wrap ${mobileMenuOpen ? 'is-open' : ''}`}
          >
            <nav className="portal-nav" aria-label="Primary Navigation">
              <NavLink
                to="/"
                end
                onClick={closeMenu}
                className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}
              >
                Home
              </NavLink>
              <NavLink
                to="/exams"
                onClick={closeMenu}
                className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}
              >
                Examinations
              </NavLink>
              <a href="/#how-to-apply" onClick={closeMenu} className="nav-link">
                How to Apply
              </a>
              <a href="/#help-support" onClick={closeMenu} className="nav-link">
                Help &amp; Support
              </a>
            </nav>

            <div className="header-auth-actions">
              <Link to="/login" onClick={closeMenu} className="btn btn-outline btn-sm">
                Login
              </Link>
              <Link to="/register" onClick={closeMenu} className="btn btn-primary btn-sm">
                Register
              </Link>
            </div>
          </div>
        </div>
      </header>

      <main id="main-content" className="portal-main">
        <div className="portal-container">{children}</div>
      </main>

      <footer className="portal-footer">
        <div className="portal-container footer-grid">
          <div>
            <div className="footer-brand">
              <PortalEmblemIcon className="icon-sm" />
              <strong>ParikshaHub</strong>
            </div>
            <p className="footer-text">
              Centralized examination application, candidate profile management, and fee tracking
              portal.
            </p>
          </div>

          <div>
            <h3 className="footer-heading">Portal Links</h3>
            <ul className="footer-links">
              <li>
                <Link to="/">Home</Link>
              </li>
              <li>
                <Link to="/exams">Available Examinations</Link>
              </li>
              <li>
                <Link to="/register">Candidate Registration</Link>
              </li>
              <li>
                <Link to="/login">Candidate Login</Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">Security &amp; Support</h3>
            <p className="footer-text">
              Passwords are hashed with bcrypt on the server. Authentication tokens are stored
              strictly in HttpOnly cookies.
            </p>
          </div>
        </div>

        <div className="portal-container footer-bottom">
          <span>© 2026 ParikshaHub Portal</span>
          <span>Local Assessment Environment</span>
        </div>
      </footer>
    </div>
  );
}
