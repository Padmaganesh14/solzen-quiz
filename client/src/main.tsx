import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { AuthProvider } from './lib/auth';
import { ApiError } from './lib/api';
import { AppRouter } from './app/router';
import './styles.css';
import './features/institution/institution.css';

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err) => {
      // A 401 that survived the refresh attempt means the session is gone.
      if (err instanceof ApiError && err.status === 401) queryClient.setQueryData(['auth', 'me'], null);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AppRouter />
        {/* Offset below the 64px app header so toasts never cover the profile or notification controls. */}
        <Toaster position="top-right" offset={76} duration={4000} richColors closeButton toastOptions={{ style: { fontFamily: 'Inter, system-ui, sans-serif' } }} />
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
