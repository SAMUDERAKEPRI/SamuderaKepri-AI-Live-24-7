import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AdminPage } from './pages/AdminPage';
import { PlayerPage } from './pages/PlayerPage';

function resolveRoute(pathname: string): 'player' | 'admin' {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return clean === '/admin' ? 'admin' : 'player';
}

export default function App() {
  const [route, setRoute] = useState<'player' | 'admin'>(() =>
    typeof window !== 'undefined' ? resolveRoute(window.location.pathname) : 'player'
  );

  useEffect(() => {
    const handlePopState = () => {
      setRoute(resolveRoute(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateTo = useCallback((path: '/' | '/admin') => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRoute(path === '/admin' ? 'admin' : 'player');
  }, []);

  return (
    <ErrorBoundary>
      {route === 'admin' ? (
        <AdminPage onNavigatePlayer={() => navigateTo('/')} />
      ) : (
        <PlayerPage onNavigateAdmin={() => navigateTo('/admin')} />
      )}
    </ErrorBoundary>
  );
}
