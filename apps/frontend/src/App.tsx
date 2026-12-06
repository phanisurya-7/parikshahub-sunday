import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { DashboardLayout } from './components/layout/DashboardLayout';
import { PortalLayout } from './components/layout/PortalLayout';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AdmitCardsPage } from './pages/AdmitCardsPage';
import { CandidateDashboard } from './pages/CandidateDashboard';
import { ExamDetailPage } from './pages/ExamDetailPage';
import { ExamsPage } from './pages/ExamsPage';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { MyApplicationsPage } from './pages/MyApplicationsPage';
import { PaymentsPage } from './pages/PaymentsPage';
import { ProfilePage } from './pages/ProfilePage';
import { RegisterPage } from './pages/RegisterPage';

function PublicShell() {
  return (
    <PortalLayout>
      <Outlet />
    </PortalLayout>
  );
}

const DASHBOARD_TITLES: Record<string, { title: string; subtitle: string }> = {
  '/dashboard': {
    title: 'Candidate Dashboard',
    subtitle: 'Authenticated candidate workspace',
  },
  '/applications': {
    title: 'My Applications',
    subtitle: 'Track submitted examination applications',
  },
  '/admit-cards': {
    title: 'Admit Cards',
    subtitle: 'View and download hall tickets for confirmed applications',
  },
  '/payments': {
    title: 'Fee Payments',
    subtitle: 'Local payment simulator and fee confirmation status',
  },
  '/profile': {
    title: 'My Profile',
    subtitle: 'Manage candidate contact information',
  },
};

function ProtectedDashboardShell() {
  const { candidate, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const headerMeta = DASHBOARD_TITLES[location.pathname] ?? DASHBOARD_TITLES['/dashboard'];

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <DashboardLayout
      title={headerMeta.title}
      subtitle={headerMeta.subtitle}
      candidateName={candidate?.fullName}
      onLogout={() => void handleLogout()}
    >
      <Outlet />
    </DashboardLayout>
  );
}

function AdaptiveExamsShell() {
  const { isAuthenticated, candidate, logout } = useAuth();
  const navigate = useNavigate();

  if (isAuthenticated) {
    const handleLogout = async () => {
      await logout();
      navigate('/login', { replace: true });
    };

    return (
      <DashboardLayout
        title="Examinations"
        subtitle="Browse open examinations and submit applications"
        candidateName={candidate?.fullName}
        onLogout={() => void handleLogout()}
      >
        <Outlet />
      </DashboardLayout>
    );
  }

  return (
    <PortalLayout>
      <Outlet />
    </PortalLayout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        {/* Public portal routes */}
        <Route element={<PublicShell />}>
          <Route path="/" element={<LandingPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/login" element={<LoginPage />} />
        </Route>

        {/* Examinations browsing (adaptive: DashboardLayout when logged in, PortalLayout for guests) */}
        <Route element={<AdaptiveExamsShell />}>
          <Route path="/exams" element={<ExamsPage />} />
          <Route path="/exams/:examId" element={<ExamDetailPage />} />
        </Route>

        {/* Protected authenticated candidate routes */}
        <Route element={<ProtectedRoute />}>
          <Route element={<ProtectedDashboardShell />}>
            <Route path="/dashboard" element={<CandidateDashboard />} />
            <Route path="/applications" element={<MyApplicationsPage />} />
            <Route path="/admit-cards" element={<AdmitCardsPage />} />
            <Route path="/payments" element={<PaymentsPage />} />
            <Route path="/profile" element={<ProfilePage />} />
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}
