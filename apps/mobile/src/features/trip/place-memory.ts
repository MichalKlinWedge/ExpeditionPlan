import { memoryMatches, type PlaceMemoryRow, type PlaceVerdict } from '@expeditionplan/core';
import { dbErrorMessage } from '@expeditionplan/sync';

import { supabase } from '@/lib/supabase';

/**
 * Pamięć miejsc na telefonie („warto / nie warto” i notatka na przyszłość, tabela `place_memories`, RPC
 * `set_place_memory`). Wpisy innych z ostatniego pobrania leżą w `localStorage`, więc widać je offline.
 * Moja ocena zapisuje się najpierw w kolejce (przeżywa restart) i od razu pokazuje się jako moja; do bazy
 * idzie, gdy jest sieć (`sendPlaceMemories` w pętli synchronizacji). Odrzucona przez bazę (np. miejsce
 * jeszcze nieodwiedzone) wypada z kolejki z komunikatem przy miejscu.
 */

const ROWS_KEY = 'place_memories';
const QUEUE_KEY = 'place_memory_queue';
const FAILED_KEY = 'place_memory_failed';

/** Ocena czekająca na wysłanie; `placeId` = id miejsca w bazie (miejsce tego wyjazdu). */
export type PendingMemory = {
  placeId: string;
  userId: string;
  author: string;
  name: string;
  lat: number | null;
  lng: number | null;
  verdict: PlaceVerdict | null;
  note: string;
  at: string;
};

const read = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Bez zapisu w magazynie — zostaje to, co było.
  }
};

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
/** Zmiana wpisów albo kolejki (pobranie, zapis, wysyłka) — karta przy punkcie odświeża się. */
export function onPlaceMemories(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const cachedMemories = (): PlaceMemoryRow[] => read<PlaceMemoryRow[]>(ROWS_KEY, []);
export const pendingMemories = (): PendingMemory[] => read<PendingMemory[]>(QUEUE_KEY, []);
/** Komunikat bazy o odrzuconej ocenie miejsca (`placeId` → treść), do pokazania przy nim. */
export const failedMemories = (): Record<string, string> => read<Record<string, string>>(FAILED_KEY, {});

/** Wpisy z bazy (RLS: moje i z miejsc moich wyjazdów) do magazynu; bez sieci zostają poprzednie. */
export async function fetchPlaceMemories(): Promise<void> {
  const { data, error } = await supabase.from('place_memories').select('id, user_id, author_name, name, lat, lng, verdict, note, updated_at');
  if (error) return;
  write(ROWS_KEY, data);
  changed();
}

/** Moja ocena i notatka do kolejki (zastępuje wcześniejszą czekającą dla tego miejsca), potem próba wysyłki. */
export function savePlaceMemory(entry: Omit<PendingMemory, 'at'>): void {
  write(QUEUE_KEY, [...pendingMemories().filter((each) => each.placeId !== entry.placeId), { ...entry, at: new Date().toISOString() }]);
  const { [entry.placeId]: _, ...rest } = failedMemories();
  write(FAILED_KEY, rest);
  changed();
  void sendPlaceMemories().catch(() => undefined);
}

let sending: Promise<void> | null = null;

/** Kolejka do bazy po kolei; błąd sieci kończy rundę (następna przy synchronizacji), błąd bazy usuwa wpis z kolejki. */
export function sendPlaceMemories(): Promise<void> {
  sending ??= (async () => {
    const queue = pendingMemories();
    if (queue.length === 0) return;
    if ((await supabase.auth.getSession()).data.session === null) return;
    let sent = false;
    for (const entry of queue) {
      const { error } = await supabase.rpc('set_place_memory', { p_place: entry.placeId, p_verdict: entry.verdict as string, p_note: entry.note });
      // Bez kodu Postgresa = nie doszło do bazy (sieć, limit czasu) — spróbujemy później.
      if (error && !error.code) break;
      if (error) write(FAILED_KEY, { ...failedMemories(), [entry.placeId]: dbErrorMessage(error, 'Nie zapisano oceny.') });
      write(QUEUE_KEY, pendingMemories().filter((each) => each.placeId !== entry.placeId || each.at !== entry.at));
      sent = true;
    }
    if (sent) await fetchPlaceMemories();
    changed();
  })().finally(() => (sending = null));
  return sending;
}

/** Wpisy z magazynu z moimi czekającymi zamiast moich zapisanych — tak widać ocenę od razu, także offline. */
export function memoriesWithPending(rows: readonly PlaceMemoryRow[], pending: readonly PendingMemory[], userId: string | null): PlaceMemoryRow[] {
  const mine = pending.filter((each) => each.userId === userId);
  if (mine.length === 0) return [...rows];
  const fake = mine.map(
    (each): PlaceMemoryRow => ({ id: `pending:${each.placeId}`, user_id: each.userId, author_name: each.author, name: each.name, lat: each.lat, lng: each.lng, verdict: each.verdict, note: each.note, updated_at: each.at }),
  );
  // Czekający zastępuje mój zapisany wpis tego miejsca — także cofnięcie oceny bez notatki (pusty wpis = brak).
  const replaced = (row: PlaceMemoryRow) => row.user_id === userId && mine.some((each) => memoryMatches({ name: each.name, at: each.lat === null || each.lng === null ? undefined : [each.lng, each.lat] }, row));
  return [...rows.filter((row) => !replaced(row)), ...fake];
}
