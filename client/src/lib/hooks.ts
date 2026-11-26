import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** Page, search and filter state for list screens. Changing a filter resets to page 1. */
export function useListState<F extends Record<string, string>>(initial: F) {
  const [page, setPage] = useState(1);
  const [search, setSearchRaw] = useState('');
  const [filters, setFiltersRaw] = useState<F>(initial);
  const setSearch = useCallback((v: string) => {
    setSearchRaw(v);
    setPage(1);
  }, []);
  const setFilter = useCallback(<K extends keyof F>(k: K, v: F[K]) => {
    setFiltersRaw((f) => ({ ...f, [k]: v }));
    setPage(1);
  }, []);
  return { page, setPage, search, setSearch, filters, setFilter, query: { page, pageSize: 20, search, ...filters } };
}

export interface Lookups {
  classes: Array<{ id: string; name: string }>;
  subjects: Array<{ id: string; name: string }>;
  teachers: Array<{ id: string; name: string }>;
}

export const useInstitutionLookups = () =>
  useQuery({ queryKey: ['institution', 'lookups'], queryFn: () => api.get<Lookups>('/institution/lookups'), staleTime: 60_000 });
