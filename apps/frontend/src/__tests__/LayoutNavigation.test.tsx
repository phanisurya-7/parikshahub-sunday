import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { PortalLayout } from '../components/layout/PortalLayout';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { StatusBanner } from '../components/ui/StatusBanner';
import { Spinner } from '../components/ui/Spinner';

describe('Phase A: Design System, Navigation & Layouts', () => {
  it('renders PortalLayout with government portal branding, navigation links, auth actions, and mobile menu toggle', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <PortalLayout>
          <div>Portal Content</div>
        </PortalLayout>
      </MemoryRouter>
    );

    expect(screen.getAllByText('ParikshaHub').length).toBeGreaterThanOrEqual(2);

    const nav = screen.getByRole('navigation', { name: 'Primary Navigation' });
    expect(within(nav).getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/');
    expect(within(nav).getByRole('link', { name: 'Examinations' }).getAttribute('href')).toBe(
      '/exams'
    );
    expect(within(nav).getByRole('link', { name: 'How to Apply' }).getAttribute('href')).toBe(
      '/#how-to-apply'
    );
    expect(within(nav).getByRole('link', { name: 'Help & Support' }).getAttribute('href')).toBe(
      '/#help-support'
    );

    expect(screen.getByRole('link', { name: 'Login' }).getAttribute('href')).toBe('/login');
    expect(screen.getByRole('link', { name: 'Register' }).getAttribute('href')).toBe('/register');

    const toggle = screen.getByRole('button', { name: 'Open navigation menu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(
      screen.getByRole('button', { name: 'Close navigation menu' }).getAttribute('aria-expanded')
    ).toBe('true');
  });

  it('renders DashboardLayout with all 7 sidebar navigation items, candidate name, and logout handler', () => {
    const onLogout = vi.fn();

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardLayout
          title="Candidate Dashboard"
          subtitle="Overview of your applications"
          candidateName="Asha Verma"
          onLogout={onLogout}
        >
          <p>Dashboard Body</p>
        </DashboardLayout>
      </MemoryRouter>
    );

    expect(screen.getByRole('heading', { name: 'Candidate Dashboard' })).toBeTruthy();
    expect(screen.getByText('Asha Verma')).toBeTruthy();

    for (const label of [
      'Dashboard',
      'Examinations',
      'My Applications',
      'Admit Cards',
      'Payments',
      'My Profile',
      'Help & Support',
    ]) {
      expect(screen.getByRole('link', { name: label })).toBeTruthy();
    }
    expect(screen.getByRole('link', { name: 'Admit Cards' }).getAttribute('href')).toBe(
      '/admit-cards'
    );

    const logoutBtn = screen.getByRole('button', { name: 'Logout' });
    fireEvent.click(logoutBtn);
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('renders reusable UI primitives (Card, Badge, StatusBanner, EmptyState, Spinner)', () => {
    render(
      <div>
        <Card title="Application Summary" subtitle="Current cycle">
          <Badge variant="success">CONFIRMED</Badge>
          <StatusBanner variant="info" title="Notice" message="Window closes at 5 PM" />
          <EmptyState
            title="No Applications Yet"
            description="Browse open exams to get started."
          />
          <Spinner label="Fetching exams..." />
        </Card>
      </div>
    );

    expect(screen.getByRole('heading', { name: 'Application Summary' })).toBeTruthy();
    expect(screen.getByText('CONFIRMED')).toBeTruthy();
    expect(screen.getByText('Window closes at 5 PM')).toBeTruthy();
    expect(screen.getByText('No Applications Yet')).toBeTruthy();
    expect(screen.getByText('Fetching exams...')).toBeTruthy();
  });
});
