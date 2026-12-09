import type { Session } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';

import { supabase } from '@/lib/supabase';

/**
 * Sesja zapisana na telefonie, nawet z wygasłym tokenem. Bez sieci `getSession()` próbuje odświeżyć token
 * (ważny godzinę), nie udaje się i zwraca `null`, choć sesja w magazynie zostaje — aplikacja uznałaby wtedy,
 * że nikt nie jest zalogowany, i offline nie dałoby się nic zapisać (zdjęcia, „Zrobione”, wydatki). Zapisy
 * i tak idą przez outbox; token odświeży się sam, gdy wróci sieć (`startAutoRefresh`). Po wylogowaniu albo
 * odrzuconym odświeżeniu biblioteka czyści magazyn — wtedy tu też `null`.
 */
function storedSession(): Session | null {
  try {
    const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
    const raw = key === undefined ? null : localStorage.getItem(key);
    const stored = raw === null ? null : (JSON.parse(raw) as Partial<Session> | null);
    return stored?.access_token && stored.refresh_token && stored.user?.id ? (stored as Session) : null;
  } catch {
    return null;
  }
}

/** Bieżąca sesja; `undefined` = jeszcze nie wiadomo (odczyt z magazynu). Bez sieci — sesja zapisana (`storedSession`). */
export function useSession(): Session | null | undefined {
  // Zapisana sesja od razu: przy słabym zasięgu odświeżenie tokenu potrafi wisieć do limitu zapytania.
  const [session, setSession] = useState<Session | null | undefined>(() => storedSession() ?? undefined);
  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session ?? storedSession()));
    const { data } = supabase.auth.onAuthStateChange((event, next) => setSession(next ?? (event === 'SIGNED_OUT' ? null : storedSession())));
    return () => data.subscription.unsubscribe();
  }, []);
  return session;
}

/** Adres powrotu z logowania — przechwytuje go `+native-intent` (bez osobnego ekranu). */
export const AUTH_REDIRECT = 'expeditionplan://auth/callback';
