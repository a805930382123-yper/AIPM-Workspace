import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildUrlWithParams,
  getPageTitle,
  parseLocation,
  readQueryParams,
  readSpaceId,
  stripForeignQueryParams,
  type AppPage,
} from './routes';

export function subscribePopState(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('popstate', listener);
  return () => window.removeEventListener('popstate', listener);
}

export type AppRouteTarget = { query?: (params: URLSearchParams) => void; promptId?: string; spaceId?: string };

export type UseAppRouteResult = {
  page: AppPage;
  pageTitle: string;
  spaceId?: string;
  navigationGeneration: number;
  getNavigationGeneration: () => number;
  navigate: (destination: AppPage, target?: AppRouteTarget) => void;
};

export function useAppRoute(): UseAppRouteResult {
  const [page, setPage] = useState<AppPage>(() =>
    typeof window !== 'undefined' ? parseLocation(window.location, window.history.state) : 'home',
  );
  const [navigationGeneration, setNavigationGeneration] = useState(0);
  const navigationGenerationRef = useRef(0);

  const getNavigationGeneration = useCallback(() => navigationGenerationRef.current, []);

  const navigate = useCallback(
    (destination: AppPage, target?: AppRouteTarget) => {
      navigationGenerationRef.current += 1;
      setNavigationGeneration(navigationGenerationRef.current);
      setPage(destination);
      if (typeof window === 'undefined') return;
      const { search, changed } = stripForeignQueryParams(destination, window.location.search);
      const currentState =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as Record<string, unknown>)
          : {};
      if (target || destination === 'workspace' || page === 'workspace') {
        const params = new URLSearchParams(search);
        if (destination === 'workspace') {
          if (target?.spaceId) params.set('space', target.spaceId);
          else params.delete('space');
          if (currentState.appPage !== page) window.history.replaceState({ ...currentState, appPage: page }, '');
        }
        target?.query?.(params);
        window.history.pushState(
          { ...currentState, appPage: destination, promptId: target?.promptId },
          '',
          buildUrlWithParams(window.location.pathname, params, window.location.hash),
        );
      } else if (changed || (currentState.appPage && currentState.appPage !== destination)) {
        window.history.replaceState(
          { ...currentState, appPage: destination, promptId: undefined },
          '',
          `${window.location.pathname}${search}${window.location.hash}`,
        );
      }
    },
    [page],
  );

  useEffect(() => {
    return subscribePopState(() => {
      const nextPage = parseLocation(window.location, window.history.state);
      navigationGenerationRef.current += 1;
      setNavigationGeneration(navigationGenerationRef.current);
      setPage(nextPage);
    });
  }, []);

  useEffect(() => {
    if (page !== 'workspace') return;
    const { pathname, search, hash } = window.location;
    const stripped = stripForeignQueryParams(page, search);
    if (stripped.changed) window.history.replaceState(window.history.state, '', `${pathname}${stripped.search}${hash}`);
  }, [page, navigationGeneration]);

  return {
    page,
    pageTitle: getPageTitle(page),
    spaceId: page === 'workspace' ? readSpaceId(readQueryParams()) : undefined,
    navigationGeneration,
    getNavigationGeneration,
    navigate,
  };
}
