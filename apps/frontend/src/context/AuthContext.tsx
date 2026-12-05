import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { fetchCurrentCandidate, logoutCandidate } from '../api/auth';
import { ApiClientError } from '../api/client';
import { CandidateProfile } from '../types/api';

interface AuthContextValue {
  candidate: CandidateProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authError: string | null;
  refreshUser: () => Promise<CandidateProfile | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshUser = useCallback(async (): Promise<CandidateProfile | null> => {
    setAuthError(null);
    try {
      const response = await fetchCurrentCandidate();
      setCandidate(response.candidate);
      return response.candidate;
    } catch (err) {
      setCandidate(null);
      // 401 simply means unauthenticated or expired cookie; only surface non-401 errors
      if (err instanceof ApiClientError && err.status !== 401) {
        setAuthError(err.message);
      } else if (!(err instanceof ApiClientError)) {
        setAuthError('Unable to verify session status.');
      }
      return null;
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const logout = useCallback(async (): Promise<void> => {
    setAuthError(null);
    try {
      await logoutCandidate();
    } catch {
      // Clear local auth state even if the network call fails so UI never remains stuck logged in
    } finally {
      setCandidate(null);
      setIsLoading(false);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      candidate,
      isAuthenticated: candidate !== null,
      isLoading,
      authError,
      refreshUser,
      logout,
    }),
    [candidate, isLoading, authError, refreshUser, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
