import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post, type Me, type SetupStatus, type SignInOptions } from './api.js';

/** The signed-in session, or null when signed out. */
export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await get<Me>('/auth/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 30_000,
  });
}

export function useSetupStatus() {
  return useQuery({ queryKey: ['setup-status'], queryFn: () => get<SetupStatus>('/setup/status') });
}

/** Ways to sign in besides a Colony password. Never needed: the password form works without it. */
export function useSignInOptions() {
  return useQuery({
    queryKey: ['sign-in-options'],
    queryFn: () => get<SignInOptions>('/auth/methods'),
    retry: false,
  });
}

/** After sign-in/out or a state change, refetch everything that depends on the session. */
export function useRefreshSession() {
  const qc = useQueryClient();
  return async () => {
    await qc.invalidateQueries({ queryKey: ['me'] });
    await qc.invalidateQueries({ queryKey: ['setup-status'] });
  };
}

export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    await post('/auth/logout').catch(() => {});
    // A fresh page, so nothing of this session stays in memory.
    qc.clear();
    window.location.assign('/login');
  };
}
