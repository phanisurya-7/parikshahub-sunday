import { ReactNode, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import {
  ClipboardCheckIcon,
  CloseIcon,
  CreditCardIcon,
  DashboardIcon,
  DocumentIcon,
  HelpCircleIcon,
  IdCardIcon,
  LogOutIcon,
  MenuIcon,
  PortalEmblemIcon,
  UserIcon,
} from '../ui/Icons';

interface DashboardLayoutProps {
  title: string;
  subtitle?: string;
  candidateName?: string;
  onLogout?: () => void;
  children: ReactNode;
}

const SIDEBAR_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: DashboardIcon, end: true },
  { to: '/exams', label: 'Examinations', icon: ClipboardCheckIcon, end: false },
  { to: '/applications', label: 'My Applications', icon: DocumentIcon, end: false },
  { to: '/admit-cards', label: 'Admit Cards', icon: IdCardIcon, end: false },
  { to: '/payments', label: 'Payments', icon: CreditCardIcon, end: false },
  { to: '/profile', label: 'My Profile', icon: UserIcon, end: false },
  { to: '/#help-support', label: 'Help & Support', icon: HelpCircleIcon, end: false },
];

export function DashboardLayout({
  title,
  subtitle,
  candidateName = 'Candidate',
  onLogout,
  children,
}: DashboardLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const closeSidebar = () => setSidebarOpen(false);

  return (
    <div className="dashboard-shell">
      <a href="#dashboard-main" className="skip-link">
        Skip to dashboard content
      </a>

      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={closeSidebar}
        />
      )}

      <aside
        id="candidate-sidebar"
        className={`dashboard-sidebar ${sidebarOpen ? 'is-open' : ''}`}
        aria-label="Candidate Sidebar Navigation"
      >
        <div className="sidebar-brand">
          <Link to="/" className="sidebar-brand-link" onClick={closeSidebar}>
            <span className="sidebar-emblem" aria-hidden="true">
              <PortalEmblemIcon className="icon-md" />
            </span>
            <div>
              <span className="sidebar-brand-name">ParikshaHub</span>
              <span className="sidebar-brand-sub">Candidate Portal</span>
            </div>
          </Link>

          <button
            type="button"
            className="sidebar-close-btn"
            aria-label="Close sidebar"
            onClick={closeSidebar}
          >
            <CloseIcon />
          </button>
        </div>

        <nav className="sidebar-nav">
          {SIDEBAR_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={closeSidebar}
                className={({ isActive }) =>
                  isActive ? 'sidebar-link active' : 'sidebar-link'
                }
              >
                <Icon className="icon-sm" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-logout-btn"
            onClick={() => {
              closeSidebar();
              onLogout?.();
            }}
          >
            <LogOutIcon className="icon-sm" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      <div className="dashboard-content-area">
        <header className="dashboard-topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="sidebar-open-btn"
              aria-label="Open sidebar navigation"
              aria-expanded={sidebarOpen}
              aria-controls="candidate-sidebar"
              onClick={() => setSidebarOpen(true)}
            >
              <MenuIcon />
            </button>
            <div>
              <h1 className="topbar-title">{title}</h1>
              {subtitle && <p className="topbar-subtitle">{subtitle}</p>}
            </div>
          </div>

          <div className="topbar-user">
            <span className="user-avatar" aria-hidden="true">
              {candidateName.trim().charAt(0).toUpperCase() || 'C'}
            </span>
            <div className="user-meta">
              <span className="user-name">{candidateName}</span>
              <span className="user-role">Registered Candidate</span>
            </div>
          </div>
        </header>

        <main id="dashboard-main" className="dashboard-main">
          {children}
        </main>
      </div>
    </div>
  );
}
