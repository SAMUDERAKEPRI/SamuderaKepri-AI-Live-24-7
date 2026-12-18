import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AdminPage } from './pages/AdminPage';
import { PlayerPage } from './pages/PlayerPage';
import { ShortsPage } from './pages/ShortsPage';

type AppRoute = 'player' | 'admin' | 'shorts';

function resolveRoute(pathname: string): AppRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/admin') return 'admin';
  if (clean === '/shorts') return 'shorts';
  return 'player';
}

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== 'undefined' ? resolveRoute(window.location.pathname) : 'player'
  );

  useEffect(() => {
    const handlePopState = () => {
      setRoute(resolveRoute(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateTo = useCallback((path: '/' | '/admin' | '/shorts') => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRoute(resolveRoute(path));
  }, []);

  return (
    <ErrorBoundary>
      {route === 'admin' ? (
        <AdminPage
          onNavigatePlayer={() => navigateTo('/')}
          onNavigateShorts={() => navigateTo('/shorts')}
        />
      ) : route === 'shorts' ? (
        <ShortsPage
          onNavigatePlayer={() => navigateTo('/')}
          onNavigateAdmin={() => navigateTo('/admin')}
        />
      ) : (
        <PlayerPage onNavigateAdmin={() => navigateTo('/admin')} />
      )}
    </ErrorBoundary>
  );
}
