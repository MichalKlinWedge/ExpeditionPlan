import { activeVariants as resolveVariants, addItem, itemMemos, lodgingMemoTarget, memosFor, memosFromRows, type PlanMemo, addPoolItem, capitalized, extraAsItem, extraPins, itemExtras, NOTABLE_EXTRAS, dayLabel, dayLodging, dayGaps, type DaySchedule, daySunMarks, type DayWeather, type EndPointWeather, formatMinutes, documentProblem, type EatOutEdit, flightLine, flightOf, hasScenarios, instantToZoned, ITEM_KIND, itemBookingRef, itemIcon, ItemInUseError, itemKindLabel, planLegLine, LODGING_STOP, lodgingContacts, mapCoverage, type MapPin, missingOnMap, moveToDay, moveWithinDay, type PlanEdit, type PlanItem, plural, proposeCuts, removeItemClosingGap, routeStopsLabel, setItemPlace, setLegRoute, routeStopTime, type Scenario, scheduleDay, type ScheduleWarning, transitLines, updateItem, votesFromRows, weatherLine, weatherVariantHint } from '@expeditionplan/core';
import {
  type CachedTrip,
  cachedTrip,
  type DayEvent,
  fetchTripNews,
  markNewsSeen,
  newsRows,
  type NewsSummary,
  recordDayEvent,
  recordVariantChoice,
  refreshTrip,
  saveElements,
  savePlanEdit,
  serialPuller,
  setVote,
  summarizeNews,
  type TripState,
  uuidv7,
  watchTrip,
} from '@expeditionplan/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Modal, Pressable, RefreshControl, ScrollView, type ScrollViewInstance, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { Button as AppButton } from '@/components/button';
import { Chip } from '@/components/chip';
import { Segmented, Tabs } from '@/components/segmented';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { DayMap, useDayStops } from '@/features/plan/day-map';
import { DayExtrasCard } from '@/features/plan/day-extras-card';
import { DayStatsCard } from '@/features/plan/day-stats-card';
import { TripStatsCard } from '@/features/plan/trip-stats-card';
import { BookingSheet } from '@/features/plan/booking-sheet';
import { ContactList } from '@/features/plan/item-facts';
import { PlacePin } from '@/features/plan/place-pin';
import { EndPointLine } from '@/features/plan/end-weather';
import { guidedPlaces, ItemDetails, itemGuide, placeGuided, prefetchGuideImages } from '@/features/plan/item-details';
import { DayPicker, ItemEditor, type ItemFields, type PlaceChange } from '@/features/plan/item-editor';
import { type MemoAccess, MemoLines, MemoSheet, type MemoSubject } from '@/features/plan/plan-memos';
import { ItemPhotoSheet, itemPhotoCount } from '@/features/plan/item-photo-sheet';
import { PoolView } from '@/features/plan/pool-view';
import { ChoicesSection } from '@/features/plan/choices-section';
import { type Voting } from '@/features/plan/variant-choice';
import { TripNewsBanner } from '@/features/plan/trip-news';
import { type LastEvent, NowCard } from '@/features/plan/now-card';
import { onBackgroundSync } from '@/features/sync/sync-loop';
import { InfoView } from '@/features/trip/info-view';
import { MealsView } from '@/features/trip/meals-view';
import { TasksView } from '@/features/trip/tasks-view';
import { JournalView } from '@/features/trip/journal-view';
import { scheduleTripReminders } from '@/features/trip/reminders';
import { useEndPointWeather, useTripWeather } from '@/features/trip/trip-weather';
import { WalletView } from '@/features/trip/wallet-view';
import { useTheme } from '@/hooks/use-theme';
import { useEditMode } from '@/lib/edit-mode';
import { localDb, remote } from '@/lib/local-db';
import { supabase } from '@/lib/supabase';

/**
 * Plan dnia na telefonie. Offline: najpierw stan z SQLite (`cachedTrip`), potem synchronizacja
 * przyrostowa (`refreshTrip`) — przy otwarciu, przeciągnięciu planu w dół, powrocie aplikacji na pierwszy plan
 * i na żywo: Realtime daje znać o każdej zmianie wyjazdu (np. edycji na webie). Godziny liczy silnik z packages/core na telefonie. Jeden dzień na ekranie;
 * domyślnie dzisiejszy, jeśli wyjazd trwa.
 */

const HARD = '#d32f2f';
const SOFT = '#b26a00';


const stamp = (iso: string) =>
  new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const hm = (instant: number | null | undefined, tz: string) => (instant == null ? '—' : instantToZoned(instant, tz).time);

/** Dzisiejszy dzień wyjazdu (data w strefie dnia), inaczej pierwszy. */
function initialDay(state: TripState): number {
  const now = Date.now();
  const today = state.doc.days.findIndex((day) => instantToZoned(now, day.tz).date === day.date);
  return Math.max(today, 0);
}

type Access = { signedIn: boolean; canAct: boolean; canAddExpense: boolean; userId: string | null };
type Props = Access & { tripId: string | null; onClose: () => void };

/** Plan w pełnoekranowym oknie nad listą wyjazdów (Start). */
export function PlanScreen({ tripId, onClose, ...access }: Props) {
  return (
    <Modal visible={tripId !== null} animationType="slide" onRequestClose={onClose}>
      <SafeAreaProvider>
        <ThemedView style={styles.fill}>
          <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
            {tripId !== null && <Plan tripId={tripId} onClose={onClose} {...access} />}
          </SafeAreaView>
        </ThemedView>
      </SafeAreaProvider>
    </Modal>
  );
}

type PlanProps = {
  tripId: string;
  /** Bez logowania: tylko stan z telefonu, bez synchronizacji. */
  signedIn: boolean;
  /** Edycja planu, „Zostajemy dłużej” i „Pomiń” — organizator i edytor (RLS). */
  canAct: boolean;
  /** Dodawanie wydatków dla widza (`can_add_expenses`); organizator i edytor dodają zawsze, jak w RLS `can_add_expense`. */
  canAddExpense: boolean;
  /** Zalogowany użytkownik — autor wpisów dziennika, przypisane zadania, głosy. */
  userId: string | null;
  /** Przycisk powrotu (okno z listy wyjazdów). */
  onClose?: () => void;
  /** Miejsce na pasek zakładek. */
  bottomInset?: number;
  /** Zakładka otwarta od razu (wejście z innego ekranu, np. zadania ze Startu). */
  tab?: PlanTabName;
};

/** Zakładki wyjazdu — kolejność jak w pasku. */
export const PLAN_TABS = ['plan', 'wallet', 'meals', 'tasks', 'journal', 'info'] as const;
export type PlanTabName = (typeof PLAN_TABS)[number];

/** Plan jednego wyjazdu. */
export function Plan({ tripId, signedIn, canAct, canAddExpense, userId, onClose, bottomInset = 0, tab }: PlanProps) {
  const theme = useTheme();
  const [mode, setMode] = useState<PlanTabName>(tab ?? 'plan');
  // Zakładka wskazana przez ekran wyżej (karta zadań na Starcie) — także po wczytaniu planu.
  useEffect(() => {
    if (tab !== undefined) setMode(tab);
  }, [tab]);
  const [trip, setTrip] = useState<CachedTrip | null>(null);
  /** Okno dopisków (punkt albo nocleg). */
  const [memoSubject, setMemoSubject] = useState<MemoSubject | null>(null);
  const [photoRef, setPhotoRef] = useState<string | null>(null);
  /** „Co nowego” — zmiany innych od ostatniej wizyty (online). */
  const [news, setNews] = useState<NewsSummary | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [lastEvent, setLastEvent] = useState<LastEvent | null>(null);
  // Tryb podgląd / edycja — ustawienie całej aplikacji na Start (`lib/edit-mode.ts`).
  const [editMode] = useEditMode();
  /** Przeciągnięcie listy w dół — ręczne odświeżenie (zamiast przycisku „Odśwież”). */
  const [pulling, setPulling] = useState(false);
  /** Liczba odświeżeń listy — zakładki, które trzymają własny stan (Zadania), zaczynają po nim od nowa. */
  const [refreshes, setRefreshes] = useState(0);
  const pullRefresh = () => {
    if (!signedIn) return;
    setPulling(true);
    setRefreshes((count) => count + 1);
    void load().finally(() => setPulling(false));
  };
  /** Punkt otwarty w szczegółach (opis, przewodnik). */
  const [detail, setDetail] = useState<PlanItem | null>(null);
  const [booking, setBooking] = useState<string | null>(null);
  /** Szczegóły otwarte „Posłuchaj” z mapy dnia — od razu czytanie na głos. */
  const [detailPlay, setDetailPlay] = useState(false);
  const [saving, setSaving] = useState(0);
  /** Id nowych punktów, zanim synchronizacja wpisze je do bazy telefonu. */
  const extraIds = useRef<Record<string, string>>({});
  const scroll = useRef<ScrollViewInstance>(null);
  // Zakładki poza planem; „Kontakty wyjazdu” z okna rezerwacji przewija Info do kontaktów.
  const tabScroll = useRef<ScrollViewInstance>(null);
  // Przeciąganie wpisu w Dzienniku — przewijanie zakładki stoi, żeby nie zabrało gestu.
  const [journalDrag, setJournalDrag] = useState(false);
  // Palec na mapie dnia — „pociągnij, żeby odświeżyć” stoi, inaczej zabiera zoom dwoma palcami.
  const [mapTouch, setMapTouch] = useState(false);
  const [toContacts, setToContacts] = useState(false);
  const showContacts = () => {
    setMode('info');
    setToContacts(true);
  };
  // Knajpa w szczegółach posiłku → ten posiłek w zakładce Posiłki.
  const [toMeal, setToMeal] = useState<string | null>(null);
  const showMeal = (itemRef: string) => {
    setMode('meals');
    setToMeal(itemRef);
  };
  /** Zapisy idą po kolei — kolejna zmiana może dotyczyć punktu dodanego przed chwilą. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [sync, setSync] = useState<{ busy: boolean; syncedAt?: string; error?: string }>({ busy: signedIn });
  const [invalid, setInvalid] = useState('');
  const [index, setIndex] = useState(0);
  const [scenario, setScenario] = useState<Scenario>('optimistic');
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const placed = useRef(false);

  const state = trip?.state ?? null;
  const weather = useTripWeather(tripId, state?.doc ?? null);
  const endWeather = useEndPointWeather(tripId, state?.doc ?? null);

  const show = useCallback((next: CachedTrip) => {
    setTrip(next);
    prefetchGuideImages(next);
    // Przypomnienia z zadań planu (jeśli włączone w Ustawieniach) — po każdym wczytaniu.
    void scheduleTripReminders(tripId, next.state.doc).catch(() => undefined);
    setInvalid('');
    // Dzień ustawia się raz — odświeżenie nie przerzuca oglądanego dnia.
    if (!placed.current) setIndex(initialDay(next.state));
    placed.current = true;
    setSync({ busy: false, syncedAt: next.syncedAt });
  }, [tripId]);

  /** `quiet` — pobranie z sygnału Realtime, bez „Synchronizuję…” w statusie. */
  const load = useCallback(async (quiet = false) => {
    if (!signedIn) return;
    if (!quiet) setSync((current) => ({ ...current, busy: true }));
    try {
      const fresh = await refreshTrip(localDb, remote, tripId);
      show(fresh);
      // „Ostatnio w telefonie” (statystyki organizatora) i nowa wizyta, potem „Co nowego” — bez czekania;
      // błąd (np. serwer przed migracją) bez znaczenia.
      const client = supabase as unknown as SupabaseClient;
      void Promise.resolve(client.rpc('touch_trip', { p_trip: tripId, p_client: 'phone' }))
        .then(() => fetchTripNews(client, tripId))
        .then(async (found) => setNews(found === null ? null : summarizeNews(found, await newsRows(client, found))))
        .catch(() => undefined);
      if (fresh.rejected.length > 0) {
        Alert.alert('Serwer nie przyjął zmiany', `${plural(fresh.rejected.length, ['zapis', 'zapisy', 'zapisów'])} z telefonu wycofano — brak uprawnień albo dane już się zmieniły.

${fresh.rejected[0]!.error}`);
      }
    } catch (e) {
      setSync((current) => ({ ...current, busy: false, error: message(e) }));
    }
  }, [tripId, signedIn, show]);

  useEffect(() => {
    const first = setTimeout(() => {
      try {
        const cached = cachedTrip(localDb, tripId);
        if (cached !== null) show(cached);
      } catch (e) {
        setInvalid(`Plan na telefonie nie przechodzi walidacji: ${message(e)}`);
      }
      void load();
    }, 0);
    const listener = AppState.addEventListener('change', (next) => {
      if (next === 'active') void load();
    });
    // Karta „Teraz / następny” przesuwa się z zegarem.
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearTimeout(first);
      listener.remove();
      clearInterval(tick);
    };
  }, [tripId, load, show]);

  // Na żywo: sygnał o zmianie wyjazdu → pobranie przyrostowe; sygnały w trakcie pobierania zlewają się w jedno.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  useEffect(() => {
    if (!signedIn) return;
    const pull = serialPuller(() => loadRef.current(true));
    const stop = watchTrip(supabase as unknown as SupabaseClient, tripId, () => void pull());
    return () => void stop();
  }, [tripId, signedIn]);

  // Wysyłka w tle (`sync-loop`) skończyła się dla tego wyjazdu: stan z bazy telefonu na ekran.
  useEffect(
    () =>
      onBackgroundSync((event) => {
        if (event.tripId !== tripId) return;
        const updated = cachedTrip(localDb, tripId);
        if (updated !== null) setTrip(updated);
        if (event.rejected.length > 0) {
          Alert.alert('Serwer nie przyjął zmiany', `${plural(event.rejected.length, ['zapis', 'zapisy', 'zapisów'])} z telefonu wycofano — brak uprawnień albo dane już się zmieniły.\n\n${event.rejected[0]!.error}`);
        }
      }),
    [tripId],
  );

  /**
   * Edycja planu (online): zmiana od razu w dokumencie na ekranie, zapis w bazie przez
   * `savePlanEdit`, potem synchronizacja do SQLite. Błąd (np. brak sieci) cofa zmianę.
   */
  const apply = (edit: PlanEdit | null) => {
    if (edit === null || trip === null) return;
    const invalidDoc = documentProblem(edit.doc);
    if (invalidDoc !== null) return Alert.alert('Nie zapisano', invalidDoc);
    const before = trip;
    setTrip({ ...trip, state: { ...trip.state, doc: edit.doc } });
    setSaving((count) => count + 1);
    queue.current = queue.current
      .then(async () => {
        const ids = await savePlanEdit(supabase as unknown as SupabaseClient, tripId, edit, { ...before.ids, ...extraIds.current });
        extraIds.current = { ...extraIds.current, ...ids };
        await load();
      })
      .catch((e: unknown) => {
        setTrip(before);
        Alert.alert('Nie zapisano zmiany', `${message(e)}\n\nEdycja planu wymaga połączenia z internetem.`);
      })
      .finally(() => setSaving((count) => count - 1));
  };

  /**
   * Knajpy wybrane przy posiłku („Knajpy w pobliżu” w szczegółach): miejsca, grupa „gdzie jemy?”,
   * warianty i kopie posiłku przez `saveElements` (online, jak edycja planu), potem synchronizacja.
   * Błąd wraca do karty — tam widać, że nie zapisano.
   */
  const saveEatOut = (edit: EatOutEdit) => {
    if (trip === null) return Promise.reject(new Error('Plan jeszcze się nie wczytał.'));
    const invalidDoc = documentProblem(edit.doc);
    if (invalidDoc !== null) return Promise.reject(new Error(invalidDoc));
    const before = trip;
    setSaving((count) => count + 1);
    const run = queue.current.then(async () => {
      const ids = await saveElements(supabase as unknown as SupabaseClient, tripId, edit.doc, edit.writes, { ...before.ids, ...extraIds.current });
      extraIds.current = { ...extraIds.current, ...ids };
      await load();
    });
    queue.current = run.catch(() => undefined).finally(() => setSaving((count) => count - 1));
    return run;
  };

  const actions: Actions | null =
    signedIn && canAct && editMode && trip !== null
      ? {
          move: (ref, direction) => apply(moveWithinDay(trip.state.doc, ref, direction)),
          moveTo: (ref, dayRef) => apply(moveToDay(trip.state.doc, ref, dayRef)),
          // Miejsce albo „Skąd” / „Dokąd” na dokumencie po zmianie pól — jeden zapis z obiema zmianami.
          update: (ref, fields, change) => {
            const edit = updateItem(trip.state.doc, ref, fields);
            const extra = change === undefined ? null : placeEdit(edit?.doc ?? trip.state.doc, ref, change);
            if (extra === null) return apply(edit);
            apply({ ...extra, changed: [...(edit?.changed ?? []).filter((each) => !extra.changed.some((other) => other.ref === each.ref)), ...extra.changed] });
          },
          add: (dayRef, fields, change) => {
            const edit = addItem(trip.state.doc, dayRef, uuidv7(), fields);
            const extra = change === undefined ? null : placeEdit(edit.doc, edit.created!.ref, change);
            // Nowy punkt idzie do bazy jako `created` — od razu z miejscem, a nowe miejsca przed nim.
            apply(extra === null ? edit : { ...extra, changed: [], created: extra.changed.find((each) => each.ref === edit.created!.ref) ?? edit.created });
          },
          addToPool: (fields, placeName, at) => apply(addPoolItem(trip.state.doc, { itemId: uuidv7(), placeId: uuidv7() }, fields, placeName, at)),
          remove: (ref) => {
            try {
              const edit = removeItemClosingGap(trip.state.doc, ref, { activeVariants: variants });
              apply(edit);
              if (edit?.shiftedMin) Alert.alert('Godziny przesunięte', `Kolejne punkty dnia zaczynają się teraz o ${edit.shiftedMin} min wcześniej.`);
            } catch (e) {
              Alert.alert('Nie można usunąć', e instanceof ItemInUseError ? e.message : message(e));
            }
          },
        }
      : null;

  /** Po zapisie z telefonu: stan z SQLite od razu na ekranie, potem wysyłka i pobranie w tle. */
  const afterLocalWrite = () => {
    const updated = cachedTrip(localDb, tripId);
    if (updated !== null) {
      setTrip(updated);
      // Oś dnia po „+15 min” / „Pomiń” od razu, także bez sieci (load niżej przelicza tylko z siecią).
      void scheduleTripReminders(tripId, updated.state.doc).catch(() => undefined);
    }
    void load(true);
  };

  /** Dopiski do punktów i noclegów (PIN, adres, telefon) z SQLite — dopisuje każdy zalogowany uczestnik, także offline. */
  const memoAccess: MemoAccess | null =
    trip === null
      ? null
      : { list: memosFromRows(trip.live.memos, new Map(Object.entries(trip.ids).map(([ref, id]) => [id, ref]))), userId: signedIn ? userId : null, canEditAll: signedIn && canAct, canWrite: signedIn, onChanged: afterLocalWrite };

  /** Zdarzenie dnia: zapis lokalny (od razu w planie), potem wysyłka przy synchronizacji. */
  const record = (dayRef: string, itemRef: string, event: DayEvent) => {
    if (trip === null) return;
    try {
      recordDayEvent(localDb, tripId, trip, dayRef, itemRef, event);
      const title = trip.state.doc.items.find((each) => each.ref === itemRef)?.title ?? '';
      setLastEvent(
        event.kind === 'delay' && event.minutes > 0
          ? { itemRef, kind: 'delay', minutes: event.minutes }
          : event.kind === 'done' && event.undo !== true
            ? { itemRef, kind: 'done', title }
            : event.kind === 'pull_from_pool' && event.undo !== true
              ? { itemRef, kind: 'pull_from_pool', title }
              : null,
      );
      setNow(Date.now());
      afterLocalWrite();
    } catch (e) {
      Alert.alert('Nie zapisano', message(e));
    }
  };

  /**
   * „Wybierz wariant”: organizator i edytor zapisują wybór jako zdarzenie dnia (outbox — widać go
   * na webie i u innych, a przypomnienie o decyzji znika); widz i niezalogowany tylko podglądają.
   */
  const choose = (groupRef: string, variantRef: string) => {
    if (trip === null) return;
    if (!signedIn || !canAct) {
      setOverrides((current) => ({ ...current, [groupRef]: variantRef }));
      return;
    }
    try {
      recordVariantChoice(localDb, tripId, trip, groupRef, variantRef);
      setOverrides(({ [groupRef]: _, ...rest }) => rest);
      afterLocalWrite();
    } catch (e) {
      Alert.alert('Nie zapisano', message(e));
    }
  };

  /** Głos za siebie (uczestnik połączony z kontem); zapis przez outbox, widać go od razu i na webie po synchronizacji. */
  const voting = useMemo((): Voting | null => {
    if (trip === null || !signedIn) return null;
    const refOf = new Map(Object.entries(trip.ids).map(([ref, rowId]) => [rowId, ref]));
    const me = (trip.live.travelers as { id: string; user_id?: string | null }[]).find((row) => userId !== null && row.user_id === userId);
    const voterRef = me === undefined ? null : (refOf.get(me.id) ?? null);
    return {
      votes: votesFromRows(trip.live.votes, refOf),
      voterRef,
      onVote: (groupRef, variantRef, withdrawn) => {
        const groupId = trip.ids[groupRef];
        if (me === undefined || groupId === undefined) return;
        try {
          setVote(localDb, tripId, me.id, { groupId, variantId: variantRef === null ? null : (trip.ids[variantRef] ?? null) }, withdrawn);
          afterLocalWrite();
        } catch (e) {
          Alert.alert('Nie zapisano głosu', message(e));
        }
      },
    };
    // afterLocalWrite czyta zawsze świeży stan z SQLite.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, signedIn, userId, tripId]);

  let status: string;
  if (!signedIn) status = sync.syncedAt ? `Niezalogowany — plan z ${stamp(sync.syncedAt)}, bez synchronizacji` : 'Ten plan nie był pobrany na telefon — zaloguj się na ekranie Start.';
  else if (saving > 0) status = 'Zapisuję zmianę…';
  else if (sync.busy) status = 'Synchronizuję…';
  else if (sync.error !== undefined) status = sync.syncedAt ? `Bez połączenia — plan z ${stamp(sync.syncedAt)}` : `Brak połączenia, a plan nie był jeszcze pobrany na telefon (${sync.error}).`;
  else status = sync.syncedAt ? `Zsynchronizowano ${stamp(sync.syncedAt)}` : '';
  if (trip !== null && trip.pending > 0) status += ` · ${plural(trip.pending, ['zmiana czeka', 'zmiany czekają', 'zmian czeka'])} na wysłanie`;
  // Ile planu jest na mapie — miejsca ze współrzędnymi i przejazdy policzone trasą (web: „Uzupełnij”, „Przelicz”).
  const coverage = trip === null ? null : mapCoverage(trip.state.doc);
  if (coverage !== null && coverage.places.total > 0) {
    status += `
Na mapie ${coverage.places.onMap} z ${coverage.places.total} miejsc${coverage.legs.routable > 0 ? ` · przejazdy z trasy: ${coverage.legs.routed} z ${coverage.legs.routable}` : ''}`;
  }
  const error = invalid;

  const variants = useMemo(() => ({ ...state?.inputs.activeVariants, ...overrides }), [state, overrides]);
  const days = state?.doc.days ?? [];
  const day = days[index];
  /** Pula — chip po ostatnim dniu (`index === days.length`): punkty poza dniami. */
  const poolCount = state?.doc.items.filter((item) => item.dayRef === undefined && item.parentRef === undefined).length ?? 0;
  const showPool = days.length > 0 && index === days.length;

  return (
    <View style={styles.fill}>
      {/* Nazwa i daty wyjazdu są w przełączniku nad planem — tu tylko powrót z listy wyjazdów (okno z Wyjazdów, bez przełącznika). */}
      {onClose && (
        <View style={styles.top}>
          <AppButton label="← Wyjazdy" onPress={onClose} small />
          <ThemedText type="smallBold" numberOfLines={1} style={styles.title}>
            {state?.doc.trip.title ?? ''}
          </ThemedText>
        </View>
      )}

      {/* Plan jeszcze niewczytany — status na górze (to jedyna treść); potem na końcu strony. */}
      {trip === null && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.status}>
          {status}
        </ThemedText>
      )}
      {error !== '' && <ThemedText style={[styles.pad, { color: HARD }]}>{error}</ThemedText>}
      {trip !== null && news !== null && (
        <TripNewsBanner
          news={news}
          now={now}
          onSeen={() => {
            setNews(null);
            void markNewsSeen(supabase as unknown as SupabaseClient, tripId).catch(() => undefined);
          }}
          onOpenItem={(ref) => {
            const item = trip.state.doc.items.find((each) => each.ref === ref);
            if (item === undefined) return;
            setDetailPlay(false);
            setDetail(item);
          }}
        />
      )}
      {trip !== null && (
        <Tabs
          options={[
            { value: 'plan', label: 'Plan' },
            { value: 'wallet', label: 'Wydatki' },
            { value: 'meals', label: 'Posiłki' },
            { value: 'tasks', label: 'Zadania' },
            { value: 'journal', label: 'Dziennik' },
            { value: 'info', label: 'Info' },
          ]}
          value={mode}
          onChange={setMode}
        />
      )}
      {trip !== null && mode !== 'plan' && (
        <ScrollView
          ref={tabScroll}
          scrollEnabled={!journalDrag}
          contentContainerStyle={[styles.content, { paddingBottom: bottomInset + Spacing.three }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={signedIn ? <RefreshControl refreshing={pulling} onRefresh={pullRefresh} /> : undefined}>
          {mode === 'wallet' ? (
            <WalletView trip={trip} tripId={tripId} canAdd={signedIn && (canAct || canAddExpense)} canEditAll={signedIn && canAct} userId={signedIn ? userId : null} onChanged={afterLocalWrite} />
          ) : mode === 'info' ? (
            <>
              <InfoView
                trip={trip}
                tripId={tripId}
                signedIn={signedIn}
                userId={signedIn ? userId : null}
                canEditAll={signedIn && canAct}
                onChanged={afterLocalWrite}
                onBooking={setBooking}
                onOpenItem={(ref) => {
                  const item = trip.state.doc.items.find((each) => each.ref === ref);
                  if (item === undefined) return;
                  setDetailPlay(false);
                  setDetail(item);
                }}
                onContactsAt={
                  toContacts
                    ? (y) => {
                        tabScroll.current?.scrollTo({ y, animated: true });
                        setToContacts(false);
                      }
                    : undefined
                }
              />
              {state !== null && <TripStatsCard state={state} variants={variants} scenario={scenario} />}
            </>
          ) : mode === 'meals' ? (
            <MealsView
              trip={trip}
              focusRef={toMeal}
              onFocusAt={(y) => {
                tabScroll.current?.scrollTo({ y, animated: true });
                setToMeal(null);
              }}
              onOpenItem={(ref) => {
                const item = trip.state.doc.items.find((each) => each.ref === ref);
                if (item === undefined) return;
                setDetailPlay(false);
                setDetail(item);
              }}
            />
          ) : mode === 'tasks' ? (
            <TasksView key={refreshes} trip={trip} tripId={tripId} signedIn={signedIn} userId={signedIn ? userId : null} canAct={signedIn && canAct} onChanged={afterLocalWrite} />
          ) : (
            <JournalView trip={trip} tripId={tripId} signedIn={signedIn} userId={signedIn ? userId : null} canEditAll={signedIn && canAct} onChanged={afterLocalWrite} onDragging={setJournalDrag} />
          )}
          <SyncStatus text={status} />
        </ScrollView>
      )}
      {mode === 'plan' && state !== null && days.length === 0 && <ThemedText style={styles.pad}>Plan nie ma jeszcze dni.</ThemedText>}

      {mode === 'plan' && state !== null && (day || showPool) && (
        <>
          {/* Dni i scenariusz na osobnym pasku — oddzielone od zakładek i od treści dnia. */}
          <View style={[styles.dayBar, { backgroundColor: theme.backgroundElement, borderBottomColor: theme.backgroundSelected }]}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsBar} contentContainerStyle={styles.chips}>
              {days.map((each, at) => (
                <Chip
                  key={each.ref}
                  active={at === index}
                  label={instantToZoned(now, each.tz).date === each.date ? `${at + 1}. dziś` : `${at + 1}. ${each.date.slice(8)}.${each.date.slice(5, 7)}`}
                  onPress={() => setIndex(at)}
                />
              ))}
              {(poolCount > 0 || actions !== null) && <Chip active={showPool} label={`Pula (${poolCount})`} onPress={() => setIndex(days.length)} />}
            </ScrollView>
            {/* Dzień bez scenariuszy (ustawienie dnia na webie): bez przełącznika, liczy się krótszy czas. */}
            {(showPool || hasScenarios(day)) && (
              <View style={styles.scenario}>
                <Segmented
                  label="Scenariusz"
                  options={[
                    { value: 'optimistic', label: 'optymistyczny' },
                    { value: 'pessimistic', label: 'pesymistyczny' },
                  ]}
                  value={scenario}
                  onChange={setScenario}
                />
              </View>
            )}
          </View>
          <ScrollView
            ref={scroll}
            contentContainerStyle={[styles.content, { paddingBottom: bottomInset + Spacing.three }]}
            refreshControl={signedIn ? <RefreshControl refreshing={pulling} onRefresh={pullRefresh} enabled={!mapTouch} /> : undefined}>
            {showPool && trip !== null && (
              <PoolView
                trip={trip}
                onMove={actions === null ? null : (ref, dayRef) => actions.moveTo(ref, dayRef)}
                onAdd={actions === null ? null : actions.addToPool}
                onOpen={(item) => {
                  setDetailPlay(false);
                  setDetail(item);
                }}
              />
            )}
            {day && (
              <>
                <Day
                  state={state}
                  dayRef={day.ref}
                  scenario={scenario}
                  variants={variants}
                  onChoose={choose}
                  voting={voting}
                  actions={actions}
                  weather={weather?.days[day.ref]}
                  weatherAt={weather?.fetchedAt}
                  endWeather={endWeather?.days}
                  onOpen={(item) => {
                    setDetailPlay(false);
                    setDetail(item);
                  }}
                  onShowMap={(y) => scroll.current?.scrollTo({ y, animated: true })}
                  onBooking={setBooking}
                  guides={trip === null ? undefined : guidedPlaces(trip)}
                  onGuide={(item, play) => {
                    setDetailPlay(play);
                    setDetail(item);
                  }}
                  placeGuided={trip === null ? undefined : (placeRef) => placeGuided(trip, placeRef)}
                  onExtraDetails={(item) => {
                    setDetailPlay(false);
                    setDetail(item);
                  }}
                  guided={trip === null ? undefined : new Set(trip.state.doc.items.filter((each) => itemGuide(trip, each) !== null).map((each) => each.ref))}
                  onMapTouch={setMapTouch}
                  memos={memoAccess === null ? undefined : { list: memoAccess.list, open: setMemoSubject }}
                  // Zdjęcia przy punkcie (dziennik): liczba na karcie i okno dodawania — zalogowany uczestnik, też offline.
                  photos={signedIn && trip !== null ? { count: (itemRef) => itemPhotoCount(trip, itemRef), open: setPhotoRef } : undefined}
                  // Dzień trwa albo minął: punkty odhacza się na liście. Trwający kończy się teraz (jak „✓ Zrobione”
                  // w karcie „Teraz”), a miniony, przyszły i postój w trasie — tylko znak, bez zmiany godzin.
                  onCheck={
                    signedIn && canAct && day.date <= instantToZoned(now, day.tz).date
                      ? (item) =>
                          record(
                            day.ref,
                            item.ref,
                            item.done ? { kind: 'done', undo: true } : { kind: 'done', ...(!item.routeStop && item.start <= Date.now() && Date.now() < item.end ? {} : { asPlanned: true }) },
                          )
                      : undefined
                  }
                  top={
                    instantToZoned(now, day.tz).date === day.date
                      ? (schedule) => (
                          <NowCard
                            schedule={schedule}
                            now={now}
                            lastEvent={lastEvent}
                            doc={state.doc}
                            pulled={state.inputs.pulled.filter((each) => each.dayRef === day.ref).map((each) => each.itemRef)}
                            onEvent={signedIn && canAct ? (itemRef, event) => record(day.ref, itemRef, event) : null}
                          />
                        )
                      : undefined
                  }
                />
                <View style={styles.nav}>
                  <Pressable disabled={index === 0} onPress={() => setIndex(index - 1)} hitSlop={12}>
                    <ThemedText type="linkPrimary" style={index === 0 && styles.hidden}>
                      ← poprzedni dzień
                    </ThemedText>
                  </Pressable>
                  <Pressable disabled={index === days.length - 1} onPress={() => setIndex(index + 1)} hitSlop={12}>
                    <ThemedText type="linkPrimary" style={index === days.length - 1 && styles.hidden}>
                      następny dzień →
                    </ThemedText>
                  </Pressable>
                </View>
              </>
            )}
            <SyncStatus text={status} />
          </ScrollView>
        </>
      )}
      {/* Po zapisie (np. knajpa jako miejsce posiłku) szczegóły pokazują punkt z odświeżonego planu. */}
      {trip !== null && (
        <ItemDetails
          trip={trip}
          item={detail === null ? null : (trip.state.doc.items.find((each) => each.ref === detail.ref) ?? detail)}
          autoPlay={detailPlay}
          onClose={() => setDetail(null)}
          tripId={tripId}
          online={signedIn}
          onSaveEatOut={signedIn && canAct ? saveEatOut : undefined}
          plan={{ scenario, variants }}
          // Atrakcja „po drodze” (poza planem) nie ma zdjęć punktu.
          journal={detail !== null && !trip.state.doc.items.some((each) => each.ref === detail.ref) ? undefined : { userId: signedIn ? userId : null, canEditAll: signedIn && canAct, onChanged: signedIn ? afterLocalWrite : undefined }}
          memos={detail !== null && !trip.state.doc.items.some((each) => each.ref === detail.ref) ? undefined : (memoAccess ?? undefined)}
          onContacts={() => {
            setDetail(null);
            showContacts();
          }}
          onMeal={(ref) => {
            setDetail(null);
            showMeal(ref);
          }}
        />
      )}
      {trip !== null && signedIn && <ItemPhotoSheet trip={trip} tripId={tripId} itemRef={photoRef} userId={userId} canEditAll={canAct} onChanged={afterLocalWrite} onClose={() => setPhotoRef(null)} />}
      {trip !== null && memoAccess !== null && <MemoSheet trip={trip} tripId={tripId} subject={memoSubject} access={memoAccess} onClose={() => setMemoSubject(null)} />}
      {trip !== null && (
        <BookingSheet
          trip={trip}
          bookingRef={booking}
          onClose={() => setBooking(null)}
          tripId={tripId}
          online={signedIn}
          onContacts={mode === 'info' ? undefined : showContacts}
          onOpenItem={(ref) => {
            const item = trip.state.doc.items.find((each) => each.ref === ref);
            if (item === undefined) return;
            setDetailPlay(false);
            setDetail(item);
          }}
        />
      )}
    </View>
  );
}

/** Synchronizacja i pokrycie mapy — na końcu strony, pod planem dnia (nie zabiera miejsca na górze). */
function SyncStatus({ text }: { text: string }) {
  const theme = useTheme();
  if (text === '') return null;
  return (
    <ThemedText type="small" themeColor="textSecondary" style={[styles.syncStatus, { borderTopColor: theme.backgroundSelected }]}>
      {text}
    </ThemedText>
  );
}

type DayProps = {
  state: TripState;
  dayRef: string;
  scenario: Scenario;
  variants: Record<string, string>;
  onChoose: (groupRef: string, variantRef: string) => void;
  /** Głosowanie nad wariantami (zalogowany); `null` = bez głosów. */
  voting?: Voting | null;
  /** Karta nad punktami dnia, liczona z tego samego harmonogramu („Teraz / następny” w dniu dzisiejszym). */
  top?: (schedule: DaySchedule) => ReactNode;
  /** Tryb edycji (organizator, edytor); `null` = tylko odczyt. */
  actions: Actions | null;
  /** Prognoza dnia (Open-Meteo) i kiedy pobrana — offline ostatnia zapisana. */
  weather?: DayWeather;
  weatherAt?: string;
  /** Prognoza w celach przejazdów (po `ref` punktu): godzina dotarcia i dzień. */
  endWeather?: Record<string, EndPointWeather>;
  /** Szczegóły punktu (dotknięcie nazwy). */
  onOpen?: (item: PlanItem) => void;
  /** Przewinięcie do mapy dnia (dotknięcie numeru albo karty punktu); `y` w treści przewijanej strony. */
  onShowMap?: (y: number) => void;
  /** Okno rezerwacji (`ref`) — przycisk przy punkcie z rezerwacją i przy noclegu. */
  onBooking?: (bookingRef: string) => void;
  /** Punkty z przewodnikiem — znaczek 📖. */
  guided?: Set<string>;
  /** Miejsca z przewodnikiem do mapy dnia i „Poczytaj / Posłuchaj” z karty pinezki. */
  guides?: Map<string, PlanItem>;
  onGuide?: (item: PlanItem, play: boolean) => void;
  /** Miejsce z opisem (atrakcja „po drodze” z miejscem) i otwarcie jej szczegółów. */
  placeGuided?: (placeRef: string) => boolean;
  onExtraDetails?: (item: PlanItem) => void;
  /** Palec na mapie dnia i po jego podniesieniu (`DayMap.onTouching`). */
  onMapTouch?: (touching: boolean) => void;
  /** Dzień trwa albo minął, a użytkownik może zapisywać zdarzenia: pole do odhaczenia przy każdym punkcie. */
  onCheck?: (item: DaySchedule['items'][number]) => void;
  /** Zdjęcia punktu: liczba wpisów ze zdjęciem i okno „📷”. */
  photos?: { count: (itemRef: string) => number; open: (itemRef: string) => void };
  /** Dopiski przy punktach i noclegu; `open` — okno dopisków. */
  memos?: { list: PlanMemo[]; open: (subject: MemoSubject) => void };
};

/** Miejsce punktu (tylko ten punkt) albo końce przejazdu; nowe nazwy tworzą miejsca bez współrzędnych. */
function placeEdit(doc: PlanEdit['doc'], ref: string, change: PlaceChange): PlanEdit | null {
  if ('place' in change) return setItemPlace(doc, ref, uuidv7(), change.place);
  const routeUrl = doc.items.find((each) => each.ref === ref)?.leg?.routeUrl ?? '';
  return setLegRoute(doc, ref, { fromId: uuidv7(), toId: uuidv7() }, { ...change, routeUrl });
}

type Actions = {
  move: (ref: string, direction: -1 | 1) => void;
  moveTo: (ref: string, dayRef: string | null) => void;
  update: (ref: string, fields: ItemFields, change?: PlaceChange) => void;
  add: (dayRef: string, fields: ItemFields, change?: PlaceChange) => void;
  /** Nowy punkt w puli; `at` — pozycja telefonu („tu, gdzie jestem”). */
  addToPool: (fields: ItemFields, placeName?: string, at?: { lat: number; lng: number }) => void;
  remove: (ref: string) => void;
};

/** Pasek z lewej karty punktu — kolor według rodzaju (jak kropki na osi dnia na webie). */
/** Nocleg — jak pinezka bazy na mapie. */
const LODGING = '#1B2A41';
const KIND_COLOR: Record<string, string> = {
  visit: '#2E7D74',
  activity: '#2E7D74',
  meal: '#E8692C',
  meetup: '#E8692C',
  transport: '#34425A',
  lodging: '#6366F1',
  errand: '#9C9584',
  free: '#10B981',
  decision: '#F59E0B',
};

/** Numer punktu jak na pinezce mapy: ten sam kolor, a wybrany na mapie — pomarańczowy. Dotknięcie pokazuje punkt na mapie. */
function StopNumber({ n, pin, chosen, onPress }: { n: number; pin: MapPin | undefined; chosen: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={`${n} — pokaż na mapie`}
      style={[styles.stopNumber, { backgroundColor: chosen ? theme.primary : pin?.base ? LODGING : theme.accent }]}>
      <ThemedText style={styles.stopNumberText}>{n}</ThemedText>
    </Pressable>
  );
}

function Day({ state, dayRef, scenario, variants, onChoose, voting, top, actions, weather, weatherAt, endWeather, onOpen, onShowMap, onBooking, guided, guides, onGuide, placeGuided: hasGuide, onExtraDetails, onMapTouch, onCheck, memos, photos }: DayProps) {
  const theme = useTheme();
  const { doc, inputs } = state;
  const [editing, setEditing] = useState<PlanItem | 'new' | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [extraFocus, setExtraFocus] = useState<string | null>(null);
  const day = doc.days.find((each) => each.ref === dayRef)!;
  const options = { scenario, activeVariants: variants, delays: inputs.delays, skipRefs: inputs.skipRefs, done: inputs.done, pulled: inputs.pulled };
  let schedule: DaySchedule | null = null;
  let failure: string | null = null;
  try {
    schedule = scheduleDay(doc, dayRef, options);
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  }
  const cuts = schedule?.slack === 'negative' || schedule?.warnings.some((each) => each.severity === 'hard') ? proposeCuts(doc, dayRef, options) : [];
  const active = resolveVariants(doc, variants);
  const groups = doc.variantGroups.filter((group) => group.dayRef === dayRef && group.scope !== 'trip' && group.scope !== 'booking');
  const notes = doc.notes.filter((note) => note.scope === 'day' && note.targetRef === dayRef);
  const places = new Map(doc.places.map((place) => [place.ref, place]));
  const byRef = new Map(doc.items.map((item) => [item.ref, item]));
  const base = day.baseRef === undefined ? undefined : places.get(day.baseRef)?.name;
  const lodging = dayLodging(doc, dayRef);
  const lodgingTarget = lodging === null ? null : lodgingMemoTarget(lodging);
  const lodgingPlace = lodging?.placeRef === undefined ? undefined : doc.places.find((each) => each.ref === lodging.placeRef);
  const sun = schedule?.facts.sun;
  // Wschód i zachód w godzinach planu: linia między kartami w miejscu tej godziny.
  // Wschód, zachód i wolny czas między punktami, po kolei godzin.
  const marks = schedule ? [...daySunMarks(schedule), ...dayGaps(schedule)].sort((a, b) => a.at - b.at) : [];
  // Przy punktach: atrakcje obok i zamienniki z „Po drodze i w pobliżu” (lista pod dniem).
  const extras = itemExtras(doc, dayRef, NOTABLE_EXTRAS);
  const { map, pinOf } = useDayStops(doc, schedule?.items.map((item) => item.ref).join(',') ?? '', lodging?.placeRef);
  const [mapPlace, setMapPlace] = useState<string | null>(null);
  const [mapFocus, setMapFocus] = useState<{ lng: number; lat: number } | null>(null);
  const dayTop = useRef(0);
  const mapTop = useRef(0);
  const showOnMap = (ref: string) => {
    const pin = pinOf.get(ref);
    if (pin === undefined) return;
    setMapPlace(pin.placeRef);
    setMapFocus({ lng: pin.lng, lat: pin.lat });
    onShowMap?.(Math.max(dayTop.current + mapTop.current - Spacing.two, 0));
  };
  /** Położenie kart punktów w dniu — pinezka na mapie przewija plan do pierwszego punktu w tym miejscu. */
  const cardTops = useRef(new Map<string, number>());
  const showInPlan = (placeRef: string | null) => {
    setMapPlace(placeRef);
    const first = map.pins.find((pin) => pin.placeRef === placeRef)?.stops[0];
    const y = first === undefined ? undefined : cardTops.current.get(first.ref);
    if (y !== undefined) onShowMap?.(Math.max(dayTop.current + y - Spacing.two, 0));
  };
  /** Lista „Po drodze i w pobliżu” pod dniem: jej położenie i położenia wpisów — przejście do atrakcji z karty punktu albo z mapy. */
  const extrasTop = useRef(0);
  const extraTops = useRef(new Map<string, number>());
  const pendingExtra = useRef<string | null>(null);
  const scrollToExtra = (id: string) => {
    const y = extraTops.current.get(id);
    if (y === undefined) return false;
    onShowMap?.(Math.max(dayTop.current + extrasTop.current + y - Spacing.two, 0));
    return true;
  };
  const showExtra = (id: string) => {
    setExtraFocus(id);
    // Zwinięta lista: przewinięcie po jej rozwinięciu, gdy wpis dostanie położenie.
    if (!extrasOpen || !scrollToExtra(id)) pendingExtra.current = id;
    setExtrasOpen(true);
  };
  const stopNumber = (ref: string) => {
    const n = map.numbers[ref];
    return n === undefined ? null : <StopNumber n={n} pin={pinOf.get(ref)} chosen={pinOf.get(ref)?.placeRef === mapPlace} onPress={() => showOnMap(ref)} />;
  };

  return (
    <View style={styles.day} onLayout={(event) => (dayTop.current = event.nativeEvent.layout.y)}>
      <ThemedText style={styles.dayTitle}>
        {capitalized(dayLabel(day.date))}
        {day.title ? ` — ${day.title}` : ''}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {base ? `baza: ${base}\n` : ''}
        {sun ? `wschód ${hm(sun.sunrise, day.tz)} · zachód ${hm(sun.sunset, day.tz)} · zmrok ${hm(sun.civilDusk, day.tz)}` : 'słońce: brak współrzędnych bazy'}
        {schedule?.facts.dst ? ' · zmiana czasu' : ''}
      </ThemedText>
      {weather && (
        <ThemedText type="smallBold" themeColor="accent">
          {weatherLine(weather)}
          {weatherAt ? (
            <ThemedText type="small" themeColor="textSecondary">
              {' '}
              · prognoza z {new Date(weatherAt).toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}
            </ThemedText>
          ) : null}
        </ThemedText>
      )}
      {(() => {
        const hint = weatherVariantHint(doc, dayRef, weather);
        if (hint === null || active.has(hint.variantRef)) return null;
        return (
          <Pressable onPress={() => onChoose(hint.groupRef, hint.variantRef)} style={[styles.hint, { borderColor: theme.primary }]}>
            <ThemedText type="small">
              Zapowiada się niepogoda — {hint.group}: <ThemedText type="smallBold">„{hint.variant}”</ThemedText> (dotknij, żeby włączyć)
            </ThemedText>
          </Pressable>
        );
      })()}
      {day.summary ? (
        <ThemedText type="small" themeColor="textSecondary">
          {day.summary}
        </ThemedText>
      ) : null}

      {/* Wybory wariantów dnia — zwijana sekcja „Wybory”. */}
      <ChoicesSection doc={doc} groups={groups} active={active} onChoose={onChoose} voting={voting} />

      {schedule && top?.(schedule)}

      {failure && <ThemedText style={{ color: HARD }}>Nie udało się policzyć dnia: {failure}</ThemedText>}

      {/* Mapa dnia nad punktami planu: numer pinezki przewija w dół do punktu, karta punktu — z powrotem do mapy. */}
      {schedule && (
        <View onLayout={(event) => (mapTop.current = event.nativeEvent.layout.y)}>
          <DayMap dayRef={dayRef} schedule={schedule} full={map} selected={mapPlace} onSelect={showInPlan} focus={mapFocus} variantsKey={[...active].sort().join()} guides={guides} onGuide={onGuide} extras={extraPins(doc, dayRef, NOTABLE_EXTRAS)} onExtra={(ref) => showExtra(ref.replace(/^extra:/, ''))} onTouching={onMapTouch} endWeather={endWeather} />
        </View>
      )}

      {schedule?.items.map((item) => {
        const source = byRef.get(item.ref);
        const place = source?.placeRef === undefined ? undefined : places.get(source.placeRef)?.name;
        const leg = source === undefined ? null : [transitLines(source), planLegLine(doc, source)].filter(Boolean).join(' · ') || null;
        const offMap = source !== undefined && missingOnMap(doc, source);
        const flight = source === undefined ? undefined : flightOf(doc, source);
        const flightText = flight === undefined ? undefined : flightLine(flight);
        const bookingRef = source === undefined ? undefined : itemBookingRef(doc, source);
        const hasBooking = bookingRef !== undefined && doc.bookings.some((each) => each.ref === bookingRef);
        return (
          <Fragment key={item.ref}>
          <ThemedView
            onLayout={(event) => cardTops.current.set(item.ref, event.nativeEvent.layout.y)}
            type="backgroundElement"
            style={[styles.item, { borderColor: theme.backgroundSelected, borderLeftColor: KIND_COLOR[item.kind] ?? theme.textSecondary }, item.child && styles.child, item.done && styles.itemDone]}>
            {/* Karta prowadzi na mapę, a nazwa — do szczegółów. */}
            {/* Bez pinezki karta nie ma `onPress` zamiast `disabled`: wyłączony Pressable na Androidzie gasi też dotknięcia
                pola „zrobione” i nazwy w środku (przejazdy, postoje w trasie, odprawa, lot). */}
            <Pressable accessible={false} onPress={pinOf.has(item.ref) ? () => showOnMap(item.ref) : undefined} style={styles.itemBody}>
              {/* Godziny, a w prawym górnym rogu — rezerwacja punktu. */}
              <View style={styles.timeRow}>
                {onCheck && (
                  <Pressable
                    onPress={() => onCheck(item)}
                    hitSlop={6}
                    style={styles.check}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: item.done === true }}
                    accessibilityLabel={`${item.done ? 'Cofnij odhaczenie' : 'Zrobione'}: ${item.title}`}>
                    <ThemedText style={styles.checkMark}>{item.done ? '☑' : '☐'}</ThemedText>
                  </Pressable>
                )}
                <ThemedText style={[styles.time, styles.timeText, { color: theme.text }]}>
                  {item.routeStop ? routeStopTime(item.durationMin) : `${item.startLocal}–${item.endLocal}${item.endDate !== day.date ? ' +1' : ''}`}
                  {item.done ? '  ✓ zrobione' : ''}
                  {inputs.pulled.some((each) => each.itemRef === item.ref) ? '  · z puli' : ''}
                </ThemedText>
                {hasBooking && onBooking && <AppButton label="🎫 Rezerwacja" small onPress={() => onBooking(bookingRef!)} />}
              </View>
              <View style={styles.titleRow}>
                {stopNumber(item.ref)}
                <Pressable disabled={source === undefined || onOpen === undefined} onPress={() => source && onOpen?.(source)} hitSlop={4} style={styles.titleText}>
                  <ThemedText type="smallBold" style={styles.itemTitle}>
                    {source ? `${itemIcon(doc, source)} ` : ''}
                    {item.title}
                    {guided?.has(item.ref) ? '  📖' : ''}
                    <ThemedText type="small" themeColor="accent">
                      {'  ›'}
                    </ThemedText>
                  </ThemedText>
                </Pressable>
              </View>
              {flightText && (
                <ThemedText type="smallBold" themeColor="accent">
                  ✈ {flightText}
                </ThemedText>
              )}
              <ThemedText type="small" themeColor="textSecondary">
                {source === undefined ? ITEM_KIND[item.kind] : itemKindLabel(source, ITEM_KIND)}
                {place && place !== item.title ? ` · ${place}` : ''}
                {item.driftMin > 15 && item.statedLocal ? ` · plan mówi ${item.statedLocal}, wychodzi +${item.driftMin} min` : ''}
              </ThemedText>
              {leg && (
                <ThemedText type="small" themeColor="textSecondary">
                  {leg}
                </ThemedText>
              )}
              <EndPointLine doc={doc} item={item} weather={endWeather?.[item.ref]} />
              {routeStopsLabel(item) && (
                <ThemedText type="small" themeColor="textSecondary">
                  {routeStopsLabel(item)}
                </ThemedText>
              )}
              {photos && source && (
                <View style={styles.lodgingActions}>
                  <AppButton small label={photos.count(source.ref) > 0 ? `📷 Zdjęcia (${photos.count(source.ref)})` : '📷 Dodaj zdjęcie'} onPress={() => photos.open(source.ref)} />
                </View>
              )}
              {memos && source && (
                <MemoLines
                  memos={itemMemos(memos.list, source)}
                  onPress={() => memos.open({ target: { itemRef: source.ref }, title: source.title, ...(source.placeRef !== undefined ? { placeRef: source.placeRef, placeName: places.get(source.placeRef)?.name } : {}) })}
                />
              )}
              {(() => {
                const marks = extras.get(item.ref);
                if (marks === undefined) return null;
                // Każda atrakcja osobno: dotknięcie rozwija listę pod dniem i przewija do niej.
                const near = marks.near.slice(0, 3);
                const more = marks.near.length - near.length;
                return (
                  <View style={styles.extraLinks}>
                    {marks.swaps.map((extra) => (
                      <Pressable key={`swap-${extra.id}`} onPress={() => showExtra(extra.id)} hitSlop={4} style={styles.extraLink}>
                        <ThemedText type="small" themeColor="accent">
                          ⇄ zamiennik: {extra.title}
                        </ThemedText>
                      </Pressable>
                    ))}
                    {near.map((extra) => (
                      <Pressable key={`near-${extra.id}`} onPress={() => showExtra(extra.id)} hitSlop={4} style={styles.extraLink}>
                        <ThemedText type="small" themeColor="accent">
                          ★ {extra.title}
                        </ThemedText>
                      </Pressable>
                    ))}
                    {more > 0 && (
                      <Pressable onPress={() => showExtra(marks.near[near.length]!.id)} hitSlop={4} style={styles.extraLink}>
                        <ThemedText type="small" themeColor="accent">
                          +{more} w pobliżu
                        </ThemedText>
                      </Pressable>
                    )}
                  </View>
                );
              })()}
              {offMap && (
                <ThemedText type="small" style={{ color: SOFT }}>
                  brak na mapie (miejsce bez współrzędnych)
                </ThemedText>
              )}
              <Warnings list={schedule!.warnings.filter((warning) => warning.itemRef === item.ref)} />
            </Pressable>
            {actions && source && (
              <View style={styles.edit}>
                <EditButton label="↑" onPress={() => actions.move(item.ref, -1)} />
                <EditButton label="↓" onPress={() => actions.move(item.ref, 1)} />
                <EditButton label="Edytuj" onPress={() => setEditing(source)} />
                <EditButton label="Przenieś" onPress={() => setMoving(item.ref)} />
                <EditButton
                  label="Usuń"
                  danger
                  onPress={() =>
                    Alert.alert('Usunąć punkt?', `„${item.title}” zniknie z planu.`, [
                      { text: 'Anuluj', style: 'cancel' },
                      { text: 'Usuń', style: 'destructive', onPress: () => actions.remove(item.ref) },
                    ])
                  }
                />
              </View>
            )}
          </ThemedView>
          {marks
            .filter((mark) => mark.afterItemRef === item.ref)
            .map((mark) =>
              mark.kind === 'gap' ? <GapLine key={`gap-${mark.at}`} from={mark.from} to={mark.to} minutes={mark.minutes} /> : <SunLine key={mark.kind} kind={mark.kind} time={mark.time} />,
            )}
          </Fragment>
        );
      })}

      {/* Nocleg na koniec dnia (baza dnia / rezerwacja tej nocy) — na mapie pinezka ⌂. */}
      {schedule && lodging && (
        <ThemedView
          type="backgroundElement"
          onLayout={(event) => cardTops.current.set(LODGING_STOP, event.nativeEvent.layout.y)}
          style={[styles.item, { borderColor: theme.backgroundSelected, borderLeftColor: LODGING }]}>
          <Pressable accessible={false} onPress={pinOf.has(LODGING_STOP) ? () => showOnMap(LODGING_STOP) : undefined} style={styles.itemBody}>
            {(lodging.booking?.checkInFrom || (lodging.booking && onBooking)) && (
              <View style={styles.timeRow}>
                <ThemedText style={[styles.time, styles.timeText, { color: theme.text }]}>{lodging.booking?.checkInFrom ? `od ${lodging.booking.checkInFrom}` : ''}</ThemedText>
                {lodging.booking && onBooking && <AppButton label="🎫 Rezerwacja" small onPress={() => onBooking(lodging.booking!.ref)} />}
              </View>
            )}
            <View style={styles.titleRow}>
              {stopNumber(LODGING_STOP)}
              <ThemedText type="smallBold" style={[styles.itemTitle, styles.titleText]}>
                🛏️ Nocleg: {lodging.name}
              </ThemedText>
            </View>
          </Pressable>
          {lodging.booking && (lodging.booking.title !== lodging.name || lodging.booking.code) ? (
            <ThemedText type="small" themeColor="textSecondary">
              {[lodging.booking.title !== lodging.name ? lodging.booking.title : null, lodging.booking.code ? `kod ${lodging.booking.code}` : null].filter(Boolean).join(' · ')}
            </ThemedText>
          ) : null}
          {!lodging.onMap && (
            <ThemedText type="small" style={{ color: SOFT }}>
              brak na mapie (miejsce bez współrzędnych)
            </ThemedText>
          )}
          {memos && lodgingTarget !== null && <MemoLines memos={memosFor(memos.list, lodgingTarget)} onPress={() => memos.open({ target: lodgingTarget, title: `Nocleg: ${lodging.name}` })} />}
          {(lodgingPlace !== undefined || (memos && lodgingTarget !== null)) && (
            // Pinezka: miejsce noclegu w Mapach Google; dopiski noclegu (PIN do drzwi, adres, gospodarz).
            <View style={styles.lodgingActions}>
              {lodgingPlace !== undefined && <PlacePin place={lodgingPlace} />}
              {memos && lodgingTarget !== null && (
                <AppButton small label={memosFor(memos.list, lodgingTarget).length > 0 ? '📝 Dopiski' : '📝 Dopisek'} onPress={() => memos.open({ target: lodgingTarget, title: `Nocleg: ${lodging.name}` })} />
              )}
            </View>
          )}
          {/* Gospodarz i inne kontakty rezerwacji tej nocy — jedno dotknięcie = połączenie. */}
          <ContactList contacts={lodgingContacts(doc, lodging)} />
        </ThemedView>
      )}

      {actions && (
        <Pressable onPress={() => setEditing('new')} hitSlop={8}>
          <ThemedText type="linkPrimary">+ Dodaj punkt</ThemedText>
        </Pressable>
      )}
      {actions && (
        <>
          <ItemEditor
            item={editing === 'new' ? null : editing}
            visible={editing !== null}
            doc={doc}
            onCancel={() => setEditing(null)}
            onSave={(fields, change) => {
              if (editing === 'new') actions.add(dayRef, fields, change);
              else if (editing !== null) actions.update(editing.ref, fields, change);
              setEditing(null);
            }}
          />
          <DayPicker
            doc={doc}
            current={dayRef}
            visible={moving !== null}
            onCancel={() => setMoving(null)}
            onPick={(target) => {
              if (moving !== null) actions.moveTo(moving, target);
              setMoving(null);
            }}
          />
        </>
      )}

      {schedule && <Warnings list={schedule.warnings.filter((warning) => warning.itemRef === undefined)} />}

      <DayStatsCard doc={doc} schedule={schedule} active={active} />

      <View onLayout={(event) => (extrasTop.current = event.nativeEvent.layout.y)}>
        <DayExtrasCard
          doc={doc}
          dayRef={dayRef}
          slackMin={schedule?.slackMin ?? null}
          open={extrasOpen}
          onToggle={() => {
            setExtrasOpen(!extrasOpen);
            setExtraFocus(null);
          }}
          focus={extraFocus}
          hasDetails={(extra) => hasGuide !== undefined && extraAsItem(doc, extra) !== null && hasGuide(extra.placeRef!)}
          onDetails={(extra) => {
            const item = extraAsItem(doc, extra);
            if (item !== null) onExtraDetails?.(item);
          }}
          onEntryLayout={(id, y) => {
            extraTops.current.set(id, y);
            if (pendingExtra.current === id) {
              pendingExtra.current = null;
              scrollToExtra(id);
            }
          }}
        />
      </View>

      {cuts.length > 0 && (
        <View style={styles.group}>
          <ThemedText type="smallBold">Co wyciąć, żeby dzień się spiął:</ThemedText>
          {cuts.map((cut) => (
            <ThemedText key={cut.itemRef} type="small" themeColor="textSecondary">
              • {cut.title} — zwalnia {cut.freesMin} min{cut.resolves ? ' (wystarczy)' : ''}
            </ThemedText>
          ))}
        </View>
      )}

      {notes.length > 0 && (
        <View style={styles.group}>
          <Pressable onPress={() => setNotesOpen(!notesOpen)} hitSlop={8}>
            <ThemedText type="linkPrimary">
              {notesOpen ? '▾' : '▸'} Notatki dnia ({notes.length})
            </ThemedText>
          </Pressable>
          {notesOpen &&
            notes.map((note, at) => (
              <ThemedText key={at} type="small" themeColor="textSecondary">
                {note.title ? `${note.title}: ` : ''}
                {note.body}
              </ThemedText>
            ))}
        </View>
      )}
    </View>
  );
}

function EditButton({ label, onPress, danger = false }: { label: string; onPress: () => void; danger?: boolean }) {
  return <AppButton label={label} onPress={onPress} small danger={danger} />;
}

function Warnings({ list }: { list: ScheduleWarning[] }) {
  return list.map((warning, at) => (
    <ThemedText key={at} type="small" style={{ color: warning.severity === 'hard' ? HARD : SOFT }}>
      {warning.severity === 'hard' ? '⚠ ' : '· '}
      {warning.message}
    </ThemedText>
  ));
}

/** Symboliczna linia wschodu / zachodu słońca między kartami planu (`daySunMarks`). */
function SunLine({ kind, time }: { kind: 'sunrise' | 'sunset'; time: string }) {
  const label = kind === 'sunrise' ? 'wschód słońca' : 'zachód słońca';
  return (
    <View accessible accessibilityLabel={`${time} ${label}`} style={styles.sunLine}>
      <ThemedText type="small" style={styles.sunText}>
        {kind === 'sunrise' ? '☀' : '☾'} {time} {label}
      </ThemedText>
      <View style={styles.sunRule} />
    </View>
  );
}

/** Wolny czas między kartami planu (`dayGaps`): bufor albo czas do zaplanowania. */
function GapLine({ from, to, minutes }: { from: string; to: string; minutes: number }) {
  return (
    <View accessible accessibilityLabel={`${from}–${to} wolne ${formatMinutes(minutes)}`} style={styles.sunLine}>
      <ThemedText type="small" style={styles.sunText}>
        {from}–{to} · wolne {formatMinutes(minutes)}
      </ThemedText>
      <View style={[styles.sunRule, styles.gapRule]} />
    </View>
  );
}

const styles = StyleSheet.create({
  extraLinks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.two, rowGap: 2 },
  extraLink: { paddingVertical: 2 },
  fill: { flex: 1 },
  lodgingActions: { flexDirection: 'row', alignItems: 'stretch', alignSelf: 'flex-start', gap: Spacing.two },
  top: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
  title: { flex: 1, textAlign: 'center' },
  pad: { padding: Spacing.three },
  status: { paddingHorizontal: Spacing.three },
  syncStatus: { borderTopWidth: 1, paddingTop: Spacing.two },
  // ScrollView domyślnie ma flexShrink: 1 — pasek dni ściskał się w pionie i ucinał tekst.
  chipsBar: { flexGrow: 0, flexShrink: 0 },
  chips: { flexDirection: 'row', gap: Spacing.two, paddingHorizontal: Spacing.three, paddingVertical: Spacing.one },
  dayBar: { borderBottomWidth: 1, paddingTop: Spacing.one, paddingBottom: Spacing.two },
  scenario: { paddingHorizontal: Spacing.three, paddingTop: Spacing.one },
  content: { padding: Spacing.three, gap: Spacing.three },
  day: { gap: Spacing.two },
  group: { gap: Spacing.one },
  item: { padding: Spacing.three, borderRadius: 14, gap: 2, borderWidth: 1, borderLeftWidth: 5 },
  time: { fontSize: 15, lineHeight: 20, fontWeight: 800, fontVariant: ['tabular-nums'] },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  timeText: { flex: 1 },
  // Pole do odhaczenia w trwającym i minionym dniu — duże (44 px), jak przy zadaniach; zrobiony punkt przygaszony.
  check: { width: 44, height: 44, marginVertical: -Spacing.two, marginLeft: -Spacing.two, alignItems: 'center', justifyContent: 'center' },
  checkMark: { fontSize: 26, lineHeight: 30 },
  itemDone: { opacity: 0.6 },
  itemTitle: { fontSize: 16, lineHeight: 22 },
  itemBody: { gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  titleText: { flexShrink: 1 },
  stopNumber: { minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  stopNumberText: { color: '#FFFFFF', fontSize: 11, lineHeight: 15, fontWeight: 800 },
  dayTitle: { fontSize: 20, lineHeight: 26, fontWeight: 800 },
  hint: { borderWidth: 1.5, borderRadius: 12, padding: Spacing.two },
  child: { marginLeft: Spacing.four },
  nav: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.three },
  hidden: { opacity: 0 },
  edit: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, paddingTop: Spacing.two },
  sunLine: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingHorizontal: Spacing.two },
  sunText: { color: SOFT, fontVariant: ['tabular-nums'] },
  sunRule: { flex: 1, height: 1, backgroundColor: SOFT, opacity: 0.5 },
  gapRule: { height: 0, backgroundColor: 'transparent', borderTopWidth: 1, borderStyle: 'dashed', borderColor: SOFT },
});
