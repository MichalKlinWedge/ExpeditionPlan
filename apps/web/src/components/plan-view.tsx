"use client";

import { activeVariants as resolveVariants, addItem, addItemAtPin, addPoolItem, bookingDetails, extraPins, itemExtras, dayChip, dayItems, dayLabel, dayLodging, dayMap, dayGaps, type DaySchedule, daySunMarks, type DayWeather, documentProblem as problem, dropItem, endPoints, type EndPointWeather, fetchEndPointWeather, fetchWeather, fieldLog, type FieldLog, flightLine, flightOf, formatMinutes, hasFieldLog, hasScenarios, instantToZoned, isTransit, ITEM_KIND, itemIcon, type KindChoice, kindChoices, kindPatch, planLegLine, linkTicket, localToday, LODGING_STOP, mapCoverage, missingOnMap, movePlace, moveToDay, moveWithinDay, type PlanEdit as Edit, type PlanItem as Item, proposeCuts, removeItemClosingGap, routeStopsLabel, routeStopTarget, routeStopTime, type Scenario, scheduleDay, setRouteStop, SLACK_LABEL, ticketBookings, ticketChoices, transitLines, type TripDocument, unlinkTicket, updateItem, type VaultDocument, WEATHER_ATTRIBUTION, weatherAlerts, weatherIcon, weatherLine, weatherPoints, weatherVariantHint, withoutDone, PLACE_VERDICT, type PlaceMemorySummary, plural, verdictLabel, itemMemos, lodgingMemoTarget, memosFor, type PlanMemo } from "@expeditionplan/core";
import { savePlanEdit, saveRulesEdit, type TripState, uuidv7 } from "@expeditionplan/sync";
import Link from "next/link";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";

import { BookingDialog } from "@/components/booking-dialog";
import { DayExtras } from "@/components/day-extras";
import { DayStats } from "@/components/day-stats";
import { ArticleIcon, InfoIcon, ListIcon, SparkIcon, TicketIcon } from "@/components/icons";
import { itemTasksHref, tasksByItem } from "@/lib/task-link";
import { PlaceLink } from "@/components/place-pin";
import { DayConstraints, DayEndField, DayNotes, DayStartField, DayScenariosField, DaySummaryField, DayVariants, ItemVariants, type OnRules } from "@/components/day-rules";
import { ItemEditor } from "@/components/item-editor";
import { MealLink } from "@/components/meal-link";
import { ItemPlaceEditor } from "@/components/item-place";
import { highlightRoute, type LatLng, PlanMap } from "@/components/plan-map";
import { itemRouteLinks, RouteSiteLink } from "@/components/route-site-link";
import { IconAction } from "@/components/icon-action";
import { VERDICT_ICON } from "@/components/place-memory";
import { MemoDialog, MemoLines, type MemoSubject, type WebMemos } from "@/components/plan-memos";
import { EndPointLine } from "@/components/end-weather";
import { ItemPhotoDialog, PhotoStrip, PhotoViewer, type PhotoSubject, type PlanPhoto } from "@/components/item-photo-dialog";
import { readChosenVariants, saveChosenVariants, shareChosenVariants } from "@/lib/plan-variants";
import { EMPTY_POOL_QUERY, guideCount, POOL_FILTER, POOL_GROUP, POOL_GUIDE, poolCount, type PoolFilter, type PoolGroupBy, poolGroups, type PoolGuide, type PoolQuery } from "@/lib/pool";
import { useExtraFilter } from "@/lib/extra-filter";
import { createClient } from "@/lib/supabase/client";
import { useHydrated } from "@/lib/use-hydrated";
import { useRefreshOnReturn } from "@/lib/use-refresh-on-return";

/**
 * Widok planu (MVP-3): dni z godzinami policzonymi przez silnik (§7), ostrzeżenia, audyt zapasu,
 * cięcia, słońce, warianty i pula, a obok mapa wybranego dnia. Silnik działa w przeglądarce —
 * przełączenie scenariusza, wariantu albo przeciągnięcie punktu przelicza dzień od razu.
 */

const SLACK: Record<string, { label: string; tone: string }> = {
  large: { label: SLACK_LABEL.large, tone: "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200" },
  small: { label: SLACK_LABEL.small, tone: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" },
  none: { label: SLACK_LABEL.none, tone: "bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200" },
  negative: { label: SLACK_LABEL.negative, tone: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200" },
};

const STATUS: Record<string, string> = {
  candidate: "kandydat",
  alternative: "alternatywa",
  does_not_fit: "nie mieści się",
  rejected: "odrzucony",
  scheduled: "w planie",
};

/** Wybór widoku „pula” zamiast dnia. */
const POOL = "pool";


const hm = (instant: number | null | undefined, tz: string) => (instant == null ? "—" : instantToZoned(instant, tz).time);

type Props = {
  state: TripState;
  tripId: string;
  ids: Record<string, string>;
  canEdit: boolean;
  /** Adres karty punktu bez klucza (`/trips/<id>/item/`); brak — tytuły bez linku (link publiczny). */
  itemBase?: string;
  /** Punkty (`ref`) z gotowym opisem przewodnika. */
  guided?: string[];
  /** Link publiczny: karta punktu jest tylko przy punktach z opisem. */
  guidedOnly?: boolean;
  /** Dzień (`ref`) albo `"pool"` z adresu (`?day=`) — powrót z karty punktu na ten sam dzień. */
  initialDay?: string;
  /** Rezerwacje punktów otwierają okno ze szczegółami i dokumentami tych rezerwacji z sejfu; link publiczny bez tego. */
  bookingDocuments?: VaultDocument[];
  /**
   * Widok w siatce strony (`PlanPageGrid`): nagłówek w 1. wierszu po lewej, przyciski w prawej kolumnie
   * przez dwa wiersze, a scenariusz i dni w 2. wierszu po lewej — wysoka kolumna narzędzi nie zostawia
   * pustego miejsca. Nagłówek i przyciski są poza widokiem, bo widok odtwarza się przy nowej wersji danych.
   */
  beside?: boolean;
  /** „Po drodze i w pobliżu”: szukanie z AI (dostęp do AI); i tak tylko w edycji. */
  extrasAi?: boolean;
  /** Oceny i notatki z pamięci miejsc (`placeRef` → `memorySummary`); link publiczny bez nich. */
  placeMemories?: Record<string, PlaceMemorySummary>;
  /** Dopiski uczestników przy punktach i noclegu (PIN, adres, telefon); link publiczny bez nich. */
  memos?: WebMemos;
  /** Organizator i edytor (bez trybu edycji): odhaczanie punktów w trwającym i minionym dniu (`schedule_events` `done`). */
  canCheck?: boolean;
  /** Członkowie: zdjęcia z dziennika przy punktach (`itemRef` → zdjęcia) — miniatury w wierszu i „📷” do dodania nowych. */
  photos?: Record<string, PlanPhoto[]>;
};

/**
 * Siatka strony planu dla `PlanView beside`: na szerokim ekranie dwie kolumny, wąsko jedna pod drugą
 * (nagłówek, przyciski, plan). Kolumny jak w planie pod spodem (plan | mapa), więc pasek dni
 * nad planem ma szerokość planu, a przyciski stoją nad mapą.
 */
export function PlanPageGrid({ header, actions, children }: { header: ReactNode; actions: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,42%)] lg:items-start lg:gap-x-6">
      <div className="lg:col-start-1 lg:row-start-1">{header}</div>
      <div className="flex flex-col items-end gap-2 lg:col-start-2 lg:row-span-2 lg:row-start-1">{actions}</div>
      {children}
    </div>
  );
}

export function PlanView({ state, tripId, ids: initialIds, canEdit, itemBase, guided, guidedOnly = false, initialDay, bookingDocuments, beside = false, extrasAi = false, placeMemories, memos, canCheck = false, photos }: Props) {
  useRefreshOnReturn();
  const { inputs } = state;
  const [doc, setDoc] = useState(state.doc);
  const [ids, setIds] = useState(initialIds);
  const [saving, setSaving] = useState<{ pending: number; error?: string; ok?: boolean; note?: string }>({ pending: 0 });
  const [scenario, setScenario] = useState<Scenario>("optimistic");
  // Okno rezerwacji otwarte z punktu planu (`ref` rezerwacji).
  const [openBooking, setOpenBooking] = useState<string | null>(null);
  const [memoSubject, setMemoSubject] = useState<MemoSubject | null>(null);
  const [photoRef, setPhotoRef] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ ref: string; index: number } | null>(null);
  const openDetails = openBooking === null ? null : bookingDetails(doc, openBooking, localToday());
  const hydrated = useHydrated();
  // Wybrany wariant zostaje na czas tej karty przeglądarki: powrót z karty punktu i zapis odświeżają widok od nowa.
  const [chosen, setChosen] = useState<Record<string, string> | null>(null);
  const overrides = useMemo(() => chosen ?? (hydrated ? readChosenVariants(tripId, doc) : {}), [chosen, hydrated, tripId, doc]);
  // Wybór zapamiętany w tej karcie trafia też do ciasteczka: film i zapowiedź pokażą ten sam wariant dnia.
  useEffect(() => {
    if (hydrated && chosen === null) shareChosenVariants(tripId, readChosenVariants(tripId, doc));
  }, [hydrated, chosen, tripId, doc]);
  const chooseVariant = (groupRef: string, variantRef: string) => {
    const next = { ...overrides, [groupRef]: variantRef };
    setChosen(next);
    saveChosenVariants(tripId, next);
  };
  const variants = useMemo(() => ({ ...inputs.activeVariants, ...overrides }), [inputs.activeVariants, overrides]);
  // Odhaczenia z tej karty, zanim strona wczyta je z bazy: `ref` → wpis albo `null` (cofnięte).
  // Chwila otwarcia planu — do sprawdzenia, czy dzień już trwa albo minął (używana dopiero po hydratacji).
  const [openedAt] = useState(() => Date.now());
  const [doneHere, setDoneHere] = useState<Record<string, { itemRef: string; at: number; asPlanned?: true } | null>>({});
  const done = useMemo(() => {
    const all = new Map(inputs.done.map((each) => [each.itemRef, each]));
    for (const [ref, each] of Object.entries(doneHere)) {
      if (each === null) all.delete(ref);
      else all.set(ref, each);
    }
    return [...all.values()];
  }, [inputs.done, doneHere]);
  const options = { scenario, activeVariants: variants, delays: inputs.delays, skipRefs: inputs.skipRefs, done, pulled: inputs.pulled };
  /**
   * Odhaczenie punktu (albo cofnięcie) — zdarzenie dnia prosto z przeglądarki, jak z telefonu: trwający punkt kończy
   * się teraz (jak „✓ Zrobione”), miniony, przyszły i postój w trasie dostają tylko znak (`asPlanned`, godziny bez zmian).
   */
  const checkDone = (dayRef: string, item: DaySchedule["items"][number]) => {
    const now = Date.now();
    const undo = item.done === true;
    const asPlanned = item.routeStop === true || !(item.start <= now && now < item.end);
    const entry = undo ? null : { itemRef: item.ref, at: now, ...(asPlanned ? { asPlanned: true as const } : {}) };
    const before = doneHere;
    setDoneHere({ ...doneHere, [item.ref]: entry });
    setSaving((current) => ({ pending: current.pending + 1 }));
    void Promise.resolve(
      createClient()
        .from("schedule_events")
        .insert({ id: uuidv7(), trip_id: tripId, day_id: ids[dayRef] ?? null, item_id: ids[item.ref] ?? null, kind: "done", payload: undo ? { undo: true } : asPlanned ? { asPlanned: true } : {}, occurred_at: new Date(now).toISOString() }),
    ).then(({ error }) => {
      if (error) {
        setDoneHere(before);
        setSaving((current) => ({ pending: current.pending - 1, error: `Nie zapisano odhaczenia: ${error.message}` }));
      } else setSaving((current) => ({ pending: current.pending - 1, ok: true }));
    });
  };
  const places = new Map(doc.places.map((place) => [place.ref, place]));
  const pool = doc.items.filter((item) => item.dayRef === undefined);
  // Prognoza Open-Meteo z przeglądarki (limit per IP); dni poza horyzontem 16 dni jej nie mają.
  const [weather, setWeather] = useState<Record<string, DayWeather>>({});
  const weatherKey = weatherPoints(doc)
    .map((point) => `${point.dayRef}@${point.lat.toFixed(2)},${point.lng.toFixed(2)}`)
    .join("|");
  useEffect(() => {
    let cancelled = false;
    void fetchWeather(weatherPoints(doc), localToday()).then(
      (days) => {
        if (!cancelled) setWeather(days);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
    // `weatherKey` streszcza miejsca i dni — bez nowego zapytania przy każdej edycji punktu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weatherKey]);
  // Prognoza w celach przejazdów (`endPoints`): godzina dotarcia i dzień w celu, po `ref` punktu.
  const [endWeather, setEndWeather] = useState<Record<string, EndPointWeather>>({});
  const endKey = endPoints(doc)
    .map((point) => `${point.itemRef}@${point.date}@${point.lat.toFixed(2)},${point.lng.toFixed(2)}`)
    .join("|");
  useEffect(() => {
    let cancelled = false;
    void fetchEndPointWeather(endPoints(doc), localToday()).then(
      (points) => {
        if (!cancelled) setEndWeather(points);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
    // `endKey` streszcza cele i dni, jak `weatherKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endKey]);
  // Widok: jeden dzień albo pula (`POOL`); mapa pokazuje to samo.
  const [mapDayRef, setMapDay] = useState<string | undefined>(() =>
    initialDay !== undefined && (initialDay === POOL || doc.days.some((day) => day.ref === initialDay)) ? initialDay : (doc.days[0]?.ref ?? (pool.length > 0 ? POOL : undefined)),
  );
  // Oglądany dzień w adresie (bez nowego wpisu w historii) — „Wstecz” w przeglądarce wraca na niego.
  useEffect(() => {
    if (mapDayRef === undefined) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("day") === mapDayRef) return;
    url.searchParams.set("day", mapDayRef);
    window.history.replaceState(null, "", url);
  }, [mapDayRef]);
  const showPool = mapDayRef === POOL;
  const [poolQuery, setPoolQuery] = useState<PoolQuery>(EMPTY_POOL_QUERY);
  const guidedRefs = new Set(guided ?? []);
  const poolShown = poolGroups(doc, pool, guidedRefs, poolQuery);
  const mapDay = showPool ? undefined : (doc.days.find((day) => day.ref === mapDayRef) ?? doc.days[0]);
  const [selected, setSelected] = useState<string | null>(null);
  // Odhaczone w terenie domyślnie znikają z mapy dnia, jak na telefonie.
  const [hideDone, setHideDone] = useState(true);
  const [drag, setDrag] = useState<{ ref: string; over: DropTarget | null } | null>(null);
  /** Własna pinezka: tryb wskazywania na mapie — miejsce nowego punktu albo pinezka dla miejsca bez współrzędnych (`place`). */
  const [pick, setPick] = useState<{ at: LatLng | null; place?: { ref: string; name: string } } | null>(null);
  const pinPlace = (ref: string, name: string) => {
    setPick({ at: null, place: { ref, name } });
    window.document.querySelector(".maplibregl-map")?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  // Kolejność na mapie = kolejność z silnika (warianty, pominięcia); przed hydratacją — z klucza.
  let mapRefs: string[] = [];
  // Punkty odhaczone w terenie („Zrobione” na telefonie) — przełącznik pod mapą je chowa, numery zostają.
  let doneRefs = new Set<string>();
  if (mapDay !== undefined) {
    try {
      const items = hydrated ? scheduleDay(doc, mapDay.ref, options).items : null;
      mapRefs = items === null ? dayItems(doc, mapDay.ref).map((item) => item.ref) : items.map((item) => item.ref);
      doneRefs = new Set((items ?? []).filter((item) => item.done).map((item) => item.ref));
    } catch {
      mapRefs = dayItems(doc, mapDay.ref).map((item) => item.ref);
    }
  }
  const fullDay = dayMap(doc, mapRefs, { baseRef: mapDay ? dayLodging(doc, mapDay.ref)?.placeRef : undefined, pool: true });
  const dayOnly = hideDone ? withoutDone(fullDay, doneRefs) : fullDay;
  // Atrakcje „po drodze i w pobliżu” dnia: gwiazdki bez numerów.
  const extraFilter = useExtraFilter();
  const map = mapDay === undefined ? dayOnly : { ...dayOnly, pins: [...dayOnly.pins, ...extraPins(doc, mapDay.ref, extraFilter)] };
  const mapKey = JSON.stringify([map.lines, map.straightLegs, map.pins.map((pin) => [pin.placeRef, pin.lat, pin.lng, pin.stops.map((stop) => stop.n), pin.pool?.length])]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- mapa przerysowuje się tylko przy zmianie tego, co pokazuje
  const stableMap = useMemo(() => map, [mapKey]);

  /** Punkt z listy albo z mapy: wyróżnienie w obu miejscach. */
  const select = (ref: string, from: "list" | "map") => {
    setSelected(ref);
    if (from !== "map") return;
    const row = document.getElementById(`item-${ref}`);
    // Atrakcja „po drodze” w zwiniętej karcie: najpierw ją rozwinąć.
    const box = row?.closest("details");
    if (box && !box.open) box.open = true;
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  /**
   * Zmiana: najpierw w dokumencie (silnik przelicza od razu), potem zapis w tle. Dokument, który
   * nie przechodzi walidacji, nie trafia do bazy; błąd zapisu cofa zmianę.
   */
  const apply = (edit: Edit | null) => {
    if (edit === null) return;
    const invalid = problem(edit.doc);
    if (invalid !== null) return setSaving({ pending: 0, error: `Nie zapisano: ${invalid}` });
    const before = doc;
    setDoc(edit.doc);
    setSaving((current) => ({ pending: current.pending + 1 }));
    void persist(edit).then(
      () => setSaving((current) => ({ pending: current.pending - 1, ok: true, ...(edit.shiftedMin ? { note: `Kolejne punkty dnia zaczynają się teraz o ${edit.shiftedMin} min wcześniej.` } : {}) })),
      (error: unknown) => {
        setDoc(before);
        setSaving((current) => ({ pending: current.pending - 1, error: error instanceof Error ? error.message : String(error) }));
      },
    );
  };

  const persist = async (edit: Edit) => {
    setIds(await savePlanEdit(createClient(), tripId, edit, ids));
  };

  /** Warianty i ograniczenia (`plan-rules`): ta sama droga co `apply`, zapis przez `saveRulesEdit`. */
  const onRules: OnRules | null = canEdit
    ? (build) => {
        let edit: ReturnType<typeof build>;
        try {
          edit = build(doc);
        } catch (error) {
          return setSaving({ pending: 0, error: error instanceof Error ? error.message : String(error) });
        }
        if (edit === null) return;
        const invalid = problem(edit.doc);
        if (invalid !== null) return setSaving({ pending: 0, error: `Nie zapisano: ${invalid}` });
        const before = doc;
        const next = edit;
        setDoc(next.doc);
        setSaving((current) => ({ pending: current.pending + 1 }));
        void saveRulesEdit(createClient(), tripId, next, ids).then(
          (known) => {
            setIds(known);
            setSaving((current) => ({ pending: current.pending - 1, ok: true }));
          },
          (error: unknown) => {
            setDoc(before);
            setSaving((current) => ({ pending: current.pending - 1, error: error instanceof Error ? error.message : String(error) }));
          },
        );
      }
    : null;

  const actions: Actions | null = canEdit
    ? {
        move: (ref, direction) => apply(moveWithinDay(doc, ref, direction)),
        moveTo: (ref, dayRef) => apply(moveToDay(doc, ref, dayRef)),
        update: (ref, patch) => apply(updateItem(doc, ref, patch)),
        edit: apply,
        add: (dayRef, fields) => apply(addItem(doc, dayRef, uuidv7(), fields)),
        addToPool: (fields, placeName) => apply(addPoolItem(doc, { itemId: uuidv7(), placeId: uuidv7() }, fields, placeName)),
        remove: (ref) => {
          try {
            apply(removeItemClosingGap(doc, ref, { activeVariants: variants }));
          } catch (error) {
            setSaving({ pending: 0, error: error instanceof Error ? error.message : String(error) });
          }
        },
      }
    : null;

  // Przeciąganie (HTML5 drag & drop, mysz): uchwyt ⠿ przy punkcie, cel = miejsce przed punktem,
  // koniec dnia albo pula. Strzałki ↑↓ i „przenieś…” zostają — dla klawiatury i ekranów dotykowych.
  const dnd: Dnd | null = canEdit
    ? {
        dragging: drag?.ref ?? null,
        over: drag?.over ?? null,
        start: (ref, event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", ref);
          const row = event.currentTarget.closest("li");
          if (row) event.dataTransfer.setDragImage(row, 16, 16);
          setDrag({ ref, over: null });
        },
        hover: (target, event) => {
          if (drag === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (drag.over?.dayRef !== target.dayRef || drag.over?.nextRef !== target.nextRef) setDrag({ ...drag, over: target });
        },
        drop: (target, event) => {
          if (drag === null) return;
          event.preventDefault();
          setDrag(null);
          apply(dropItem(doc, drag.ref, target.dayRef, target.nextRef));
        },
        end: () => setDrag(null),
      }
    : null;

  // Pasek zapisu tylko przy zapisie, błędzie albo po zapisie — bez stałego „zapisuje się od razu”.
  const status = canEdit && (saving.pending > 0 || saving.error || saving.ok) && (
    <p className="sticky top-0 z-10 -mx-4 bg-[var(--background)] px-4 py-1 text-xs text-zinc-500">
      {saving.pending > 0 ? "Zapisuję…" : saving.error ? <span className="msg-error">{saving.error}</span> : `Zapisano.${saving.note ? ` ${saving.note}` : ""}`}
    </p>
  );
  const top = (
    <>
      {/* Dzień bez scenariuszy (ustawienie dnia): bez przełącznika, liczy się krótszy czas. */}
      {(mapDay === undefined || hasScenarios(mapDay)) && (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>Scenariusz:</span>
        {(["optimistic", "pessimistic"] as const).map((each) => (
          <button
            key={each}
            onClick={() => setScenario(each)}
            aria-pressed={scenario === each}
            className="toggle-chip">
            {each === "optimistic" ? "optymistyczny (krótsze czasy)" : "pesymistyczny (dłuższe czasy)"}
          </button>
        ))}
      </div>
      )}

      {/* Na stronie planu (`beside`) to samo jest w „i” przy tytule (`CoverageInfo`). */}
      {!beside && <Coverage doc={doc} />}

      {(mapDay !== undefined || showPool) && (
        <DayTabs
          doc={doc}
          current={mapDay?.ref ?? POOL}
          pool={pool.length > 0 || canEdit ? pool.length : null}
          onChoose={(ref) => {
            setMapDay(ref);
            setSelected(null);
            setPick(null);
          }}
          weather={weather}
          dnd={dnd}
          below={canEdit}
        />
      )}
    </>
  );

  return (
    // `beside`: elementy widoku stają w siatce strony (`contents`); pasek zapisu przykleja się wtedy w całej siatce.
    <div className={beside ? "contents" : "flex flex-col gap-6"}>
      {beside ? (
        <>
          <div className="flex flex-col gap-6 lg:col-start-1 lg:row-start-2">{top}</div>
          {status && <div className="sticky top-0 z-10 lg:col-span-2 lg:row-start-3">{status}</div>}
        </>
      ) : (
        <>
          {status}
          {top}
        </>
      )}

      <div className="flex flex-col gap-6 lg:col-span-2 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,42%)] lg:items-start">
        {(mapDay !== undefined || showPool) && (
          <aside className="flex flex-col gap-2 lg:sticky lg:top-24 lg:order-last">
            <PlanMap
              map={stableMap}
              // Inny wariant to inne pinezki: mapa dopasowuje się do nich od nowa, tak jak przy zmianie dnia.
              fitKey={`${mapDay?.ref ?? POOL}:${[...resolveVariants(doc, variants)].sort().join()}`}
              selected={selected}
              onSelect={(ref) => select(ref, "map")}
              editing={
                canEdit
                  ? {
                      picking: pick !== null,
                      picked: pick?.at ?? null,
                      onPick: (at) => {
                        if (pick?.place) {
                          apply(movePlace(doc, pick.place.ref, at));
                          setPick(null);
                        } else setPick({ at });
                      },
                      onMovePlace: (placeRef, at) => apply(movePlace(doc, placeRef, at)),
                    }
                  : null
              }
            />
            {doneRefs.size > 0 && (
              <button type="button" onClick={() => setHideDone((value) => !value)} aria-pressed={hideDone} title={hideDone ? "Pokaż na mapie punkty i trasy odhaczone w terenie" : "Schowaj z mapy punkty i trasy odhaczone w terenie (numery zostają)"} className="toggle-chip self-start text-sm">
                ✓ Ukryj zrobione ({doneRefs.size})
              </button>
            )}
            {pick?.place && (
              <div className="flex flex-col gap-2 rounded-lg border border-signal/60 p-2 text-sm">
                <p className="text-xs text-zinc-500">Kliknij mapę tam, gdzie jest „{pick.place.name}” — potem pinezkę można przeciągnąć.</p>
                <button onClick={() => setPick(null)} className="btn-secondary btn-sm self-start">
                  Anuluj
                </button>
              </div>
            )}
            {canEdit && mapDay !== undefined && !pick?.place && (
              <div className="flex flex-col gap-2 text-sm">
                {pick === null ? (
                  <button onClick={() => setPick({ at: null })} className="btn-secondary btn-sm self-start">
                    + Dodaj punkt na mapie
                  </button>
                ) : (
                  <div className="flex flex-col gap-2 rounded-lg border border-signal/60 p-2">
                    <p className="text-xs text-zinc-500">
                      {pick.at === null ? "Kliknij mapę w miejscu nowego punktu" : "Nowy punkt w zaznaczonym miejscu"} — na koniec dnia „{dayLabel(mapDay.date)}”.
                    </p>
                    {pick.at !== null && (
                      <AddItemForm
                        autoFocus
                        onAdd={(fields) => {
                          apply(addItemAtPin(doc, mapDay.ref, { itemId: uuidv7(), placeId: uuidv7() }, pick.at!, fields));
                          setPick(null);
                        }}
                      />
                    )}
                    <button onClick={() => setPick(null)} className="btn-secondary btn-sm self-start">
                      Anuluj
                    </button>
                  </div>
                )}
              </div>
            )}
            {showPool ? (
              <p className="text-xs text-zinc-500">
                Szare kropki: punkty z puli{canEdit && map.pins.some((pin) => pin.movable) ? " · własne pinezki można przeciągnąć" : ""}.
              </p>
            ) : (
              <p className="text-xs text-zinc-500">
                Numery = kolejność dnia. Linia ciągła: trasa po drogach („Przelicz przejazdy”), przerywana: prosto między miejscami
                {map.pins.some((pin) => pin.pool) ? " · szare kropki: pula" : ""}
                {map.pins.some((pin) => pin.base) ? " · fioletowa: nocleg" : ""}
                {canEdit && map.pins.some((pin) => pin.movable) ? " · własne pinezki można przeciągnąć" : ""}.
              </p>
            )}
          </aside>
        )}

        <div className="flex flex-col gap-6">
          {doc.days.length === 0 && <p className="text-sm text-zinc-500">Plan nie ma jeszcze dni.</p>}
          {mapDay !== undefined && (
            <Day
              key={mapDay.ref}
              doc={doc}
              dayRef={mapDay.ref}
              options={options}
              active={resolveVariants(doc, variants)}
              onChoose={chooseVariant}
              places={places}
              actions={actions}
              onPin={canEdit ? pinPlace : null}
              onRules={onRules}
              dnd={dnd}
              numbers={map.numbers}
              selected={selected}
              onSelect={(ref) => select(ref, "list")}
              weather={weather[mapDay.ref]}
              endWeather={endWeather}
              // Pinezki do strony Miejsca tylko dla członków — publiczny link jej nie ma.
              tripId={guidedOnly ? undefined : tripId}
              itemBase={itemBase}
              guided={guided}
              guidedOnly={guidedOnly}
              onBooking={bookingDocuments ? setOpenBooking : null}
              field={fieldLog(doc, mapDay.ref, { ...inputs, done })}
              // Dzień trwa albo minął (data dnia w jego strefie) — dopiero po hydratacji, bo zegar jest w przeglądarce.
              onCheck={canCheck && hydrated && mapDay.date <= instantToZoned(openedAt, mapDay.tz).date ? (item) => checkDone(mapDay.ref, item) : undefined}
              fieldVariants={inputs.activeVariants}
              extrasAi={canEdit && extrasAi && !guidedOnly}
              placeMemories={placeMemories}
              memos={memos === undefined || guidedOnly ? undefined : { list: memos.list, open: setMemoSubject }}
              photos={photos === undefined || guidedOnly ? undefined : { list: photos, open: setPhotoRef, view: (ref, index) => setViewer({ ref, index }) }}
            />
          )}
          {Object.keys(weather).length > 0 && <p className="text-xs text-zinc-500">{WEATHER_ATTRIBUTION}</p>}

          {showPool && (
            <section className="flex flex-col gap-2 card p-4">
              <h2 className="card-title">Pula — poza dniami ({pool.length})</h2>
              {pool.length === 0 && (
                <p className="text-sm text-zinc-500">
                  Pula jest pusta. Dodaj tu atrakcje, miejsca i pomysły na później — albo przenieś punkt z dnia („przenieś… → do puli”, przeciągnięcie na przycisk „Pula”).
                </p>
              )}
              {actions && <PoolAddForm areas={[...new Set(doc.items.flatMap((item) => (item.area ? [item.area] : [])))]} onAdd={actions.addToPool} />}
              {pool.length > 0 && <PoolToolbar doc={doc} pool={pool} guided={guidedRefs} query={poolQuery} onChange={setPoolQuery} />}
              {pool.length > 0 && poolShown.length === 0 && <p className="text-sm text-zinc-500">Żaden punkt puli nie pasuje do filtrów.</p>}
              {poolShown.map(({ key, label, items }) => (
                <div key={key} className="text-sm">
                  <p className="font-medium">
                    {label} <span className="font-normal text-zinc-500">({items.length})</span>
                  </p>
                  <ul className="ml-4 flex flex-col text-zinc-600 dark:text-zinc-400">
                    {items.map((item) => (
                      <li key={item.ref} id={`item-${item.ref}`} className={`flex items-center gap-1 rounded ${selected === item.ref ? "bg-signal/10" : ""}`}>
                        {dnd ? <DragHandle onStart={(event) => dnd.start(item.ref, event)} onEnd={dnd.end} /> : <span aria-hidden="true">•</span>}
                        <span>
                          {itemBase && (!guidedOnly || guided?.includes(item.ref)) ? (
                            <Link href={`${itemBase}${encodeURIComponent(item.ref)}`} title="Szczegóły i opis miejsca" {...routeHover(item.ref)} className="hover:text-sea hover:underline">
                              {item.title}
                            </Link>
                          ) : (
                            item.title
                          )}{" "}
                          <span className="text-zinc-500">· {STATUS[item.planStatus]}</span>
                          <RouteLink doc={doc} item={item} />
                          {itemBase && item.kind !== "lodging" && guided?.includes(item.ref) && (
                            <Link href={`${itemBase}${encodeURIComponent(item.ref)}`} title="Opis miejsca gotowy — otwórz" aria-label="Opis miejsca" className="btn-mini btn-icon ml-1.5">
                              <ArticleIcon className="size-3.5" />
                            </Link>
                          )}
                          {itemBase && canEdit && item.kind !== "lodging" && !guided?.includes(item.ref) && (
                            <Link href={`${itemBase}${encodeURIComponent(item.ref)}`} title="Karta punktu — „Przygotuj opis z Wikipedii (AI)”" className="btn-mini ml-1.5">
                              <SparkIcon className="size-3" />
                              opis AI
                            </Link>
                          )}
                          {item.priority === "must" && <span className="text-zinc-500"> · koniecznie</span>}
                          {missingOnMap(doc, item) && <span className="ml-2 rounded bg-amber-100 px-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">brak na mapie</span>}
                          {canEdit && missingOnMap(doc, item) && item.placeRef && (
                            <PinButton onClick={() => pinPlace(item.placeRef!, doc.places.find((place) => place.ref === item.placeRef)?.name ?? item.title)} />
                          )}
                        </span>
                        {actions && <MoveSelect doc={doc} current={undefined} onMove={(dayRef) => actions.moveTo(item.ref, dayRef)} />}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
      {openDetails && bookingDocuments && (
        <BookingDialog tripId={tripId} details={openDetails} documents={bookingDocuments.filter((each) => ids[openDetails.booking.ref] !== undefined && each.bookingId === ids[openDetails.booking.ref])} onClose={() => setOpenBooking(null)} />
      )}
      {memoSubject !== null && memos !== undefined && <MemoDialog memos={memos} subject={memoSubject} onClose={() => setMemoSubject(null)} />}
      {photoRef !== null && photos !== undefined && <ItemPhotoDialog subject={photoSubject(doc, ids, tripId, itemBase, photoRef, photos[photoRef]?.length ?? 0)} onClose={() => setPhotoRef(null)} />}
      {viewer !== null && photos?.[viewer.ref] !== undefined && (
        <PhotoViewer
          title={doc.items.find((each) => each.ref === viewer.ref)?.title ?? "Punkt"}
          photos={photos[viewer.ref]!}
          start={viewer.index}
          {...(itemBase !== undefined ? { cardHref: `${itemBase}${encodeURIComponent(viewer.ref)}` } : {})}
          onClose={() => setViewer(null)}
        />
      )}
    </div>
  );
}

/** Przy „brak na mapie” w edycji: wskazanie miejsca kliknięciem w mapę. */
function PinButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} className="btn-mini ml-1.5">
      postaw pinezkę
    </button>
  );
}

/** Gdzie upuścić punkt: przed `nextRef` w dniu (brak = na koniec dnia) albo do puli (`dayRef: null`). */
type DropTarget = { dayRef: string | null; nextRef?: string };

type Dnd = {
  dragging: string | null;
  over: DropTarget | null;
  start: (ref: string, event: React.DragEvent<HTMLElement>) => void;
  hover: (target: DropTarget, event: React.DragEvent<HTMLElement>) => void;
  drop: (target: DropTarget, event: React.DragEvent<HTMLElement>) => void;
  end: () => void;
};

/**
 * Wybór dnia: mini przyciski nad planem (data, pogoda). Widać jeden dzień, mapa pokazuje ten sam.
 * Ostatni przycisk to pula (punkty poza dniami). Punkt przeciągnięty na przycisk dnia trafia
 * na koniec tego dnia, na „Pulę” — do puli.
 */
function DayTabs({
  doc,
  current,
  pool,
  onChoose,
  weather,
  dnd,
  below,
}: {
  doc: TripDocument;
  current: string;
  /** Liczba punktów w puli; `null` = bez przycisku „Pula”. */
  pool: number | null;
  onChoose: (ref: string) => void;
  weather: Record<string, DayWeather>;
  dnd: Dnd | null;
  below: boolean;
}) {
  const alerts = new Set(weatherAlerts(doc, weather, localToday()).map((alert) => alert.dayRef));
  return (
    // Pod paskiem „Zapisuję…” w trybie edycji; przewija się w bok, gdy dni jest dużo.
    <nav aria-label="Dni planu" className={`sticky ${below ? "top-6" : "top-0"} z-10 -mx-4 flex gap-1.5 overflow-x-auto bg-[var(--background)] px-4 py-2`}>
      {doc.days.map((day, index) => {
        const active = day.ref === current;
        const over = dnd?.dragging != null && dnd.over?.dayRef === day.ref && dnd.over.nextRef === undefined;
        const sky = weather[day.ref];
        return (
          <button
            key={day.ref}
            onClick={() => onChoose(day.ref)}
            onDragOver={dnd ? (event) => dnd.hover({ dayRef: day.ref }, event) : undefined}
            onDrop={dnd ? (event) => dnd.drop({ dayRef: day.ref }, event) : undefined}
            aria-current={active ? "true" : undefined}
            title={day.title ? `${dayLabel(day.date)} — ${day.title}` : dayLabel(day.date)}
            className={`flex shrink-0 flex-col items-center rounded-lg border px-2.5 py-1 text-xs leading-tight transition-colors ${
              active ? "border-sea bg-sea text-white" : over ? "border-sea bg-sea-light/60 dark:bg-sea/20" : "border-zinc-300 hover:border-sea dark:border-zinc-700"
            }`}>
            <span className="font-semibold">Dzień {index + 1}</span>
            <span className={active ? "text-white/85" : "text-zinc-500"}>
              {dayChip(day.date)}
              {sky ? ` ${weatherIcon(sky.code)}` : ""}
              {alerts.has(day.ref) ? " ⚠" : ""}
            </span>
          </button>
        );
      })}
      {pool !== null && (
        <button
          onClick={() => onChoose(POOL)}
          onDragOver={dnd ? (event) => dnd.hover({ dayRef: null }, event) : undefined}
          onDrop={dnd ? (event) => dnd.drop({ dayRef: null }, event) : undefined}
          aria-current={current === POOL ? "true" : undefined}
          title="Punkty poza dniami"
          className={`flex shrink-0 flex-col items-center rounded-lg border border-dashed px-2.5 py-1 text-xs leading-tight transition-colors ${
            current === POOL
              ? "border-solid border-sea bg-sea text-white"
              : dnd?.dragging != null && dnd.over?.dayRef === null
                ? "border-sea bg-sea-light/60 dark:bg-sea/20"
                : "border-zinc-400 hover:border-sea dark:border-zinc-600"
          }`}>
          <span className="font-semibold">Pula</span>
          <span className={current === POOL ? "text-white/85" : "text-zinc-500"}>{pool} pkt</span>
        </button>
      )}
    </nav>
  );
}

/** Symboliczna linia wschodu / zachodu słońca między punktami planu (`daySunMarks`). */
function SunLine({ kind, time }: { kind: "sunrise" | "sunset"; time: string }) {
  const label = kind === "sunrise" ? "wschód słońca" : "zachód słońca";
  return (
    <li aria-label={`${time} ${label}`} className="relative flex items-center gap-3 border-l-2 border-zinc-200 py-0.5 pl-4 text-xs text-amber-700 dark:border-zinc-800 dark:text-amber-300">
      <span aria-hidden="true" className="absolute top-1/2 -left-px h-px w-4 bg-amber-400/70 dark:bg-amber-600/70" />
      <span aria-hidden="true" className="w-28 shrink-0 tabular-nums">
        {kind === "sunrise" ? "☀" : "☾"} {time}
      </span>
      <span aria-hidden="true" className="shrink-0">{label}</span>
      <span aria-hidden="true" className="h-px flex-1 border-t border-dashed border-amber-400/70 dark:border-amber-600/70" />
    </li>
  );
}

/** Wolny czas między punktami (`dayGaps`): bufor albo czas do zaplanowania, zwykle przed stałą godziną. */
function GapLine({ from, to, minutes }: { from: string; to: string; minutes: number }) {
  return (
    <li aria-label={`${from}–${to} wolne ${formatMinutes(minutes)}`} className="relative flex items-center gap-3 border-l-2 border-dashed border-zinc-300 py-1 pl-4 text-xs text-zinc-500 dark:border-zinc-700">
      <span aria-hidden="true" className="w-28 shrink-0 tabular-nums">
        {from}–{to}
      </span>
      <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">wolne {formatMinutes(minutes)}</span>
      <span aria-hidden="true" className="shrink-0">bufor albo czas do zaplanowania</span>
      <span aria-hidden="true" className="h-px flex-1 border-t border-dashed border-zinc-300 dark:border-zinc-700" />
    </li>
  );
}

function DragHandle({ onStart, onEnd }: { onStart: (event: React.DragEvent<HTMLElement>) => void; onEnd: () => void }) {
  return (
    <span
      draggable
      onDragStart={onStart}
      onDragEnd={onEnd}
      title="Przeciągnij, żeby przenieść"
      aria-hidden="true"
      className="cursor-grab px-0.5 text-zinc-400 select-none hover:text-zinc-700 active:cursor-grabbing dark:hover:text-zinc-200">
      ⠿
    </span>
  );
}

/** Ile planu jest na mapie: miejsca ze współrzędnymi i przejazdy policzone trasą. `null` = nie ma czego liczyć. */
function coverageText(doc: TripDocument): string | null {
  const { places, legs } = mapCoverage(doc);
  if (places.total === 0 && legs.routable === 0) return null;
  return [
    `Na mapie ${places.onMap} z ${places.total} miejsc`,
    legs.routable > 0 ? `przejazdy z trasy: ${legs.routed} z ${legs.routable}` : null,
    places.onMap < places.total ? "miejsca bez współrzędnych mają znaczek „brak na mapie”" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Coverage({ doc }: { doc: TripDocument }) {
  const text = coverageText(doc);
  return text === null ? null : <p className="text-sm text-zinc-600 dark:text-zinc-400">{text}</p>;
}

/** „i” przy tytule planu: po najechaniu (albo fokusie klawiaturą) — ile planu jest na mapie. */
export function CoverageInfo({ doc }: { doc: TripDocument }) {
  const text = coverageText(doc);
  if (text === null) return null;
  return (
    <span className="group relative inline-flex align-middle">
      <button type="button" aria-label={text} className="rounded-full text-zinc-400 hover:text-sea focus-visible:text-sea">
        <InfoIcon className="size-5" />
      </button>
      <span role="tooltip" className="pointer-events-none absolute top-full left-0 z-30 mt-1 hidden w-72 rounded-lg border border-zinc-200 bg-[var(--background)] px-3 py-2 text-xs font-normal text-zinc-700 shadow-md group-focus-within:block group-hover:block dark:border-zinc-700 dark:text-zinc-300">
        {text}
      </span>
    </span>
  );
}

type Actions = {
  move: (ref: string, direction: -1 | 1) => void;
  moveTo: (ref: string, dayRef: string | null) => void;
  update: (ref: string, patch: Partial<Item>) => void;
  /** Gotowa zmiana planu (miejsce punktu). */
  edit: (edit: Edit | null) => void;
  add: (dayRef: string, fields: Pick<Item, "title" | "kind"> & Partial<Item>) => void;
  /** Nowy punkt w puli; `placeName` — nowe miejsce (bez współrzędnych). */
  addToPool: (fields: Pick<Item, "title" | "kind"> & Partial<Item>, placeName?: string) => void;
  remove: (ref: string) => void;
};

/** „bilet…” przy przejeździe bez biletu: rezerwacja, która go pokrywa (karta komunikacji, bilet). */
function TicketSelect({ doc, onPick }: { doc: TripDocument; onPick: (bookingRef: string) => void }) {
  return (
    <select
      value=""
      onChange={(event) => event.target.value !== "" && onPick(event.target.value)}
      title="Podepnij rezerwację jako bilet tego przejazdu"
      className="ml-2 max-w-36 rounded border border-zinc-300 bg-transparent px-1 text-xs text-zinc-500 dark:border-zinc-700"
      aria-label="Podepnij bilet">
      <option value="">bilet…</option>
      {ticketBookings(doc).map((booking) => (
        <option key={booking.ref} value={booking.ref}>
          {booking.title}
        </option>
      ))}
    </select>
  );
}

/** „Przenieś do…” — inny dzień albo pula. */
function MoveSelect({ doc, current, onMove }: { doc: TripDocument; current: string | undefined; onMove: (dayRef: string | null) => void }) {
  return (
    <select
      value=""
      onChange={(event) => onMove(event.target.value === "pool" ? null : event.target.value)}
      className="ml-2 max-w-36 rounded border border-zinc-300 bg-transparent px-1 text-xs text-zinc-500 dark:border-zinc-700"
      aria-label="Przenieś do">
      <option value="">przenieś…</option>
      {doc.days
        .filter((day) => day.ref !== current)
        .map((day) => (
          <option key={day.ref} value={day.ref}>
            {dayLabel(day.date)}
          </option>
        ))}
      {current !== undefined && <option value="pool">do puli</option>}
    </select>
  );
}

function AddItemForm({ onAdd, autoFocus = false }: { onAdd: (fields: Pick<Item, "title" | "kind"> & Partial<Item>) => void; autoFocus?: boolean }) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<KindChoice>("visit");
  const [duration, setDuration] = useState("60");
  return (
    <form
      className="flex flex-wrap items-center gap-2 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() === "") return;
        onAdd({ title: title.trim(), ...kindPatch(null, kind), durationMin: Number(duration) || undefined });
        setTitle("");
      }}>
      <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Nowy punkt" autoFocus={autoFocus} className="flex-1 field px-2 py-1" />
      <select value={kind} onChange={(event) => setKind(event.target.value as KindChoice)} className="field px-2 py-1">
        {kindChoices(ITEM_KIND).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
      <input value={duration} onChange={(event) => setDuration(event.target.value)} type="number" min={0} className="w-20 field px-2 py-1" aria-label="Czas trwania w minutach" />
      <span className="text-xs text-zinc-500">min</span>
      <button className="btn-secondary btn-sm">Dodaj</button>
    </form>
  );
}

/**
 * Dodawanie do puli: atrakcja, miejsce albo pomysł — bez dnia, jako „kandydat”. Nazwa miejsca tworzy
 * miejsce bez współrzędnych: potem „Uzupełnij współrzędne miejsc” albo pinezka przy „brak na mapie”.
 */
function PoolAddForm({ areas, onAdd }: { areas: string[]; onAdd: Actions["addToPool"] }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<KindChoice>("visit");
  const [place, setPlace] = useState("");
  const [area, setArea] = useState("");
  const [description, setDescription] = useState("");
  const [duration, setDuration] = useState("");
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="btn-secondary btn-sm self-start">
        + Dodaj do puli (atrakcja, miejsce, pomysł)
      </button>
    );
  return (
    <form
      className="flex flex-col gap-2 panel p-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() === "") return;
        onAdd(
          {
            title: title.trim(),
            ...kindPatch(null, kind),
            ...(area.trim() ? { area: area.trim() } : {}),
            ...(description.trim() ? { description: description.trim() } : {}),
            ...(Number(duration) > 0 ? { durationMin: Number(duration) } : {}),
          },
          place,
        );
        setTitle("");
        setPlace("");
        setDescription("");
        setDuration("");
      }}>
      <div className="flex flex-wrap gap-2">
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Co? np. Park Güell, kolacja na dachu, kajaki" autoFocus className="min-w-48 flex-1 field px-2 py-1" />
        <select value={kind} onChange={(event) => setKind(event.target.value as KindChoice)} className="field px-2 py-1" aria-label="Rodzaj">
          {kindChoices(ITEM_KIND).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        <input value={place} onChange={(event) => setPlace(event.target.value)} placeholder="Miejsce (opcjonalnie) — nazwa do znalezienia na mapie" className="min-w-48 flex-1 field px-2 py-1" />
        <input value={area} onChange={(event) => setArea(event.target.value)} placeholder="Obszar (np. Marrakesz)" list="pool-areas" className="w-44 field px-2 py-1" />
        <datalist id="pool-areas">
          {areas.map((each) => (
            <option key={each} value={each} />
          ))}
        </datalist>
        <input value={duration} onChange={(event) => setDuration(event.target.value)} type="number" min={0} placeholder="min" className="w-20 field px-2 py-1" aria-label="Czas trwania w minutach" />
      </div>
      <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} placeholder="Opis, dlaczego warto, warunki (opcjonalnie)" className="field px-2 py-1" />
      <div className="flex items-center gap-3">
        <button className="btn-primary btn-sm" disabled={title.trim() === ""}>
          Dodaj do puli
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn-mini">
          zamknij
        </button>
        <span className="text-xs text-zinc-500">Miejsce bez współrzędnych: potem „Uzupełnij współrzędne miejsc” albo pinezka.</span>
      </div>
    </form>
  );
}

/** Najechanie na nazwę punktu albo „🗺 trasa” podświetla jego linię na mapie; punkt bez linii niczego nie zmienia. */
const routeHover = (ref: string) => ({
  onMouseEnter: () => highlightRoute(ref),
  onMouseLeave: () => highlightRoute(null),
  onFocus: () => highlightRoute(ref),
  onBlur: () => highlightRoute(null),
});

/** Linki do trasy przy tytule punktu jako ikony serwisu (`itemRouteLinks`); najechanie podświetla linię na mapie. */
function RouteLink({ doc, item }: { doc: TripDocument; item: Item }) {
  return itemRouteLinks(doc, item).map(({ url, label }) => <RouteSiteLink key={url} url={url} label={label} {...routeHover(item.ref)} className="ml-1.5" />);
}

/** Grupowanie, opis (wszystkie / z opisem / bez), filtry z licznikami i szukanie; „wyczyść” wraca do całej puli. */
function PoolToolbar({ doc, pool, guided, query, onChange }: { doc: TripDocument; pool: TripDocument["items"]; guided: ReadonlySet<string>; query: PoolQuery; onChange: (query: PoolQuery) => void }) {
  const toggle = (filter: PoolFilter) => onChange({ ...query, filters: query.filters.includes(filter) ? query.filters.filter((each) => each !== filter) : [...query.filters, filter] });
  const narrowed = query.guide !== "all" || query.filters.length > 0 || query.text.trim() !== "";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <span className="flex items-center gap-1.5">
        <span className="text-xs text-zinc-500">grupuj:</span>
        {(Object.keys(POOL_GROUP) as PoolGroupBy[]).map((key) => (
          <button key={key} onClick={() => onChange({ ...query, groupBy: key })} aria-pressed={query.groupBy === key} className="toggle-chip">
            {POOL_GROUP[key]}
          </button>
        ))}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="text-xs text-zinc-500">opis:</span>
        {(Object.keys(POOL_GUIDE) as PoolGuide[]).map((key) => (
          <button key={key} onClick={() => onChange({ ...query, guide: key })} aria-pressed={query.guide === key} className="toggle-chip">
            {POOL_GUIDE[key]} ({guideCount(pool, guided, key)})
          </button>
        ))}
      </span>
      {(Object.keys(POOL_FILTER) as PoolFilter[]).some((key) => poolCount(doc, pool, key) > 0 || query.filters.includes(key)) && (
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-zinc-500">tylko:</span>
          {(Object.keys(POOL_FILTER) as PoolFilter[]).map((key) => {
            const count = poolCount(doc, pool, key);
            if (count === 0 && !query.filters.includes(key)) return null;
            return (
              <button key={key} onClick={() => toggle(key)} aria-pressed={query.filters.includes(key)} className="toggle-chip">
                {POOL_FILTER[key]} ({count})
              </button>
            );
          })}
        </span>
      )}
      <input value={query.text} onChange={(event) => onChange({ ...query, text: event.target.value })} placeholder="Szukaj w puli…" className="w-48 field px-2 py-1 text-sm" aria-label="Szukaj w puli" />
      {narrowed && (
        <button onClick={() => onChange({ ...EMPTY_POOL_QUERY, groupBy: query.groupBy })} className="btn-mini">
          wyczyść — pokaż całą pulę
        </button>
      )}
    </div>
  );
}

type DayProps = {
  /** Prognoza dnia (Open-Meteo); brak — dzień poza horyzontem albo bez współrzędnych. */
  weather?: DayWeather;
  /** Prognoza w celach przejazdów, po `ref` punktu. */
  endWeather?: Record<string, EndPointWeather>;
  doc: TripDocument;
  dayRef: string;
  options: Parameters<typeof scheduleDay>[2];
  active: Set<string>;
  onChoose: (groupRef: string, variantRef: string) => void;
  places: Map<string, TripDocument["places"][number]>;
  actions: Actions | null;
  /** Postawienie pinezki miejscu bez współrzędnych — `null` dla widza. */
  onPin: ((placeRef: string, name: string) => void) | null;
  /** Warianty i ograniczenia — `null` dla widza. */
  onRules: OnRules | null;
  dnd: Dnd | null;
  /** Numery punktów na mapie — tylko dla dnia, który jest na mapie. */
  numbers: Record<string, number> | null;
  selected: string | null;
  onSelect: (ref: string) => void;
  /** Pinezka przy polu miejsca w edycji punktu i przy noclegu (strona Miejsca). */
  tripId?: string;
  itemBase?: string;
  guided?: string[];
  guidedOnly: boolean;
  /** Adres wiersza rezerwacji; `null` — bez linków. */
  /** Otwiera okno rezerwacji; `null` — bez przycisku (link publiczny). */
  onBooking: ((bookingRef: string) => void) | null;
  /** Przebieg dnia z telefonu (`schedule_events`): opóźnienia, pominięcia, „zrobione”, pula, warianty. */
  field: FieldLog;
  /** Warianty wybrane na telefonie (groupRef → variantRef). */
  fieldVariants: Record<string, string>;
  /** Szukanie „po drodze i w pobliżu” z AI (edycja + dostęp do AI). */
  extrasAi: boolean;
  placeMemories?: Record<string, PlaceMemorySummary>;
  /** Dopiski przy punktach i noclegu; `open` — okno dopisków. */
  memos?: { list: PlanMemo[]; open: (subject: MemoSubject) => void };
  /** Pole do odhaczenia przy punktach (trwający albo miniony dzień, organizator i edytor). */
  onCheck?: (item: DaySchedule["items"][number]) => void;
  /** Zdjęcia przy punktach: liczba w dzienniku i okno dodawania. */
  photos?: { list: Record<string, PlanPhoto[]>; open: (itemRef: string) => void; view: (itemRef: string, index: number) => void };
};

/**
 * Oceny miejsca przy punkcie planu: 👍 i 👎 z liczbą osób, 📝 przy samych notatkach; podpowiedź wymienia wpisy.
 * Moja ocena jest pogrubiona. Prowadzi do miejsca na stronie „Miejsca”, gdzie się ocenia.
 */
/** Dane okna zdjęć punktu: id wierszy z bazy, dzień punktu, planowana godzina, link do karty. */
function photoSubject(doc: TripDocument, ids: Record<string, string>, tripId: string, itemBase: string | undefined, ref: string, count: number): PhotoSubject {
  const item = doc.items.find((each) => each.ref === ref);
  const day = item?.dayRef === undefined ? undefined : doc.days.find((each) => each.ref === item.dayRef);
  const dayId = day === undefined ? undefined : ids[day.ref];
  return {
    tripId,
    itemId: ids[ref],
    title: item?.title ?? "Punkt",
    day: day === undefined || dayId === undefined ? undefined : { id: dayId, label: dayLabel(day.date), date: day.date, tz: day.tz },
    ...(item?.time && "start" in item.time ? { plannedTime: item.time.start } : {}),
    ...(itemBase !== undefined ? { cardHref: `${itemBase}${encodeURIComponent(ref)}` } : {}),
    count,
  };
}

function MemoryBadge({ memory, href }: { memory: PlaceMemorySummary; href: string }) {
  const tip = memory.entries
    .map((entry) => `${entry.mine ? "Ty" : entry.author}${entry.verdict ? `: ${VERDICT_ICON[entry.verdict]} ${PLACE_VERDICT[entry.verdict]}` : ""}${entry.note ? ` — ${entry.note}` : ""}`)
    .join("\n");
  const notes = memory.entries.filter((entry) => entry.note).length;
  return (
    <Link href={href} title={`Ocena miejsca\n${tip}`} aria-label={`Ocena miejsca: ${verdictLabel(memory) ?? plural(notes, ["notatka", "notatki", "notatek"])}`} className="btn-mini ml-1.5 tabular-nums">
      {memory.worth > 0 && <span className={memory.mine?.verdict === "worth" ? "font-bold" : ""}>{VERDICT_ICON.worth} {memory.worth}</span>}
      {memory.notWorth > 0 && <span className={`${memory.worth > 0 ? "ml-1" : ""} ${memory.mine?.verdict === "not_worth" ? "font-bold" : ""}`}>{VERDICT_ICON.not_worth} {memory.notWorth}</span>}
      {memory.worth + memory.notWorth === 0 && <span>📝 {notes}</span>}
    </Link>
  );
}

/** Kolor kropki na osi dnia według rodzaju punktu. */
const DOT: Record<string, string> = {
  visit: "bg-sea",
  activity: "bg-sea",
  meal: "bg-signal",
  meetup: "bg-signal",
  transport: "bg-zinc-700 dark:bg-zinc-300",
  lodging: "bg-indigo-500",
  errand: "bg-zinc-400",
  free: "bg-emerald-500",
  decision: "bg-amber-500",
};

function BookingButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title="Rezerwacja: szczegóły i dokumenty z sejfu" aria-label="Rezerwacja" className="btn-mini btn-icon ml-1.5">
      <TicketIcon className="size-3.5" />
    </button>
  );
}

function Day({ doc, dayRef, options, active, onChoose, places, actions, onPin, onRules, dnd, numbers, selected, onSelect, weather, endWeather, tripId, itemBase, guided, guidedOnly, onBooking, field, fieldVariants, extrasAi, placeMemories, memos, onCheck, photos }: DayProps) {
  const day = doc.days.find((each) => each.ref === dayRef)!;
  const [editing, setEditing] = useState<string | null>(null);
  const hydrated = useHydrated();
  let schedule: DaySchedule | null = null;
  let failure: string | null = null;
  try {
    // Godziny tylko w przeglądarce — patrz `useHydrated`.
    if (hydrated) schedule = scheduleDay(doc, dayRef, options);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const cuts = schedule?.slack === "negative" || schedule?.warnings.some((each) => each.severity === "hard") ? proposeCuts(doc, dayRef, options) : [];
  const byRef = new Map(doc.items.map((item) => [item.ref, item]));
  const base = day.baseRef === undefined ? undefined : places.get(day.baseRef)?.name;
  const lodging = dayLodging(doc, dayRef);
  const lodgingTarget = lodging === null ? null : lodgingMemoTarget(lodging);
  /** Okno dopisków punktu: sam punkt, a przy punkcie z miejscem także dopiski tego miejsca. */
  const memoSubjectOf = (source: Item): MemoSubject => ({ target: { itemRef: source.ref }, title: source.title, ...(source.placeRef !== undefined ? { placeRef: source.placeRef, placeName: places.get(source.placeRef)?.name } : {}) });
  const sun = schedule?.facts.sun;
  // Wschód i zachód w godzinach planu: linia między punktami w miejscu tej godziny.
  // Do tego wolny czas między punktami; oba znaczniki po kolei godzin.
  const marks = schedule ? [...daySunMarks(schedule), ...dayGaps(schedule)].sort((a, b) => a.at - b.at) : [];
  // Przy punktach: atrakcje obok i zamienniki z „Po drodze i w pobliżu”.
  const extras = itemExtras(doc, dayRef, useExtraFilter());
  // Zadania dotyczące punktów (ikona prowadzi na „Zadania” i je tam zaznacza; bez linku publicznego).
  const itemTasks = tripId === undefined ? new Map<string, TripDocument["tasks"]>() : tasksByItem(doc.tasks);
  const showExtras = () => {
    const box = document.getElementById(`extras-${dayRef}`);
    if (box instanceof HTMLDetailsElement) box.open = true;
    box?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <>
    <section className="flex flex-col gap-3 card p-4">
      <header className="card-title flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="first-letter:uppercase">
            {dayLabel(day.date)}
            {day.title ? ` — ${day.title}` : ""}
          </h2>
          <p className="text-xs text-zinc-500">
            {base ? `baza: ${base} · ` : ""}
            {sun ? `wschód ${hm(sun.sunrise, day.tz)} · zachód ${hm(sun.sunset, day.tz)} · zmrok ${hm(sun.civilDusk, day.tz)}` : "słońce: brak współrzędnych bazy"}
            {schedule?.facts.dst ? " · zmiana czasu" : ""}
          </p>
        </div>
        {schedule?.slack && (
          <span className={`rounded-full px-3 py-1 text-xs ${SLACK[schedule.slack]!.tone}`}>
            {SLACK[schedule.slack]!.label}
            {schedule.slackMin !== null ? ` (${schedule.slackMin} min)` : ""}
          </span>
        )}
      </header>

      {weather && <p className="text-sm font-semibold text-sea dark:text-teal-300">{weatherLine(weather)}</p>}
      {(() => {
        // „Go / no-go”: niepogoda w ciągu 2 dni, a w dniu są punkty pod gołym niebem.
        const alert = weather ? weatherAlerts(doc, { [dayRef]: weather }, localToday())[0] : undefined;
        if (alert === undefined) return null;
        return (
          <p className="rounded-xl border-2 border-signal/60 bg-signal/5 px-3 py-1.5 text-sm">
            <strong>⚠ Go / no-go:</strong> pod gołym niebem — {alert.outdoor.join(", ")}.
            {alert.hint ? "" : " Plan nie ma wariantu na pogodę."}
          </p>
        );
      })()}
      {(() => {
        // Niepogoda w dniu z wariantem pogodowym — podpowiedź B (tylko przełączenie widoku, działa też w podglądzie).
        const hint = weatherVariantHint(doc, dayRef, weather);
        if (hint === null || active.has(hint.variantRef)) return null;
        return (
          <button onClick={() => onChoose(hint.groupRef, hint.variantRef)} className="self-start rounded-xl border-2 border-signal/60 bg-signal/5 px-3 py-1.5 text-left text-sm">
            Zapowiada się niepogoda — {hint.group}: <strong>„{hint.variant}”</strong> (pokaż)
          </button>
        );
      })()}

      {onRules === null ? (
        day.summary && <p className="text-sm text-zinc-600 dark:text-zinc-400">{day.summary}</p>
      ) : (
        <DaySummaryField dayRef={dayRef} value={day.summary} onRules={onRules} />
      )}

      {hasFieldLog(field) && <FieldSummary field={field} tz={day.tz} />}

      <DayVariants doc={doc} dayRef={dayRef} active={active} onChoose={onChoose} onRules={onRules} field={fieldVariants} votesHref={tripId ? `/trips/${tripId}/votes` : undefined} />

      {failure && <p className="text-sm msg-error">Nie udało się policzyć dnia: {failure}</p>}

      {schedule && (
        <ol className="flex flex-col gap-1 text-sm">
          {schedule.items.map((item, index) => {
            const source = byRef.get(item.ref);
            const n = numbers?.[item.ref];
            // Górna połowa wiersza = przed tym punktem, dolna = przed następnym widocznym.
            const target = (event: React.DragEvent<HTMLElement>): DropTarget => {
              const box = event.currentTarget.getBoundingClientRect();
              return event.clientY < box.top + box.height / 2 ? { dayRef, nextRef: item.ref } : { dayRef, nextRef: schedule!.items[index + 1]?.ref };
            };
            const dropHere = dnd?.over?.dayRef === dayRef && dnd.over.nextRef === item.ref && dnd.dragging !== item.ref;
            const warnings = schedule.warnings.filter((warning) => warning.itemRef === item.ref);
            const place = source?.placeRef === undefined ? undefined : places.get(source.placeRef)?.name;
            const leg = source === undefined ? null : [transitLines(source), planLegLine(doc, source)].filter(Boolean).join(" · ") || null;
            const flight = source === undefined ? undefined : flightOf(doc, source);
            const flightText = flight === undefined ? undefined : flightLine(flight);
            const offMap = source !== undefined && missingOnMap(doc, source);
            const bookingRef = source?.bookingRef ?? source?.leg?.ticketBookingRef;
            const booking = bookingRef === undefined ? undefined : doc.bookings.find((each) => each.ref === bookingRef);
            const openBooking = booking === undefined || onBooking === null ? null : () => onBooking(booking.ref);
            return (
              <Fragment key={item.ref}>
              <li
                id={`item-${item.ref}`}
                onDragOver={dnd && source ? (event) => dnd.hover(target(event), event) : undefined}
                onDrop={dnd && source ? (event) => dnd.drop(target(event), event) : undefined}
                className={`relative flex flex-col border-l-2 border-zinc-200 pb-1.5 pl-4 dark:border-zinc-800 ${item.child ? "ml-6" : ""} ${selected === item.ref ? "rounded-r bg-signal/10" : ""} ${dnd?.dragging === item.ref ? "opacity-40" : ""}`}>
                {dropHere && <span aria-hidden="true" className="absolute -top-0.5 right-0 left-2 h-1 rounded bg-sea" />}
                {/* Zrobiony punkt: kropka na osi z ✓, a wiersz przygaszony — jak na telefonie. */}
                {item.done ? (
                  <span aria-hidden="true" className="absolute top-0.5 -left-[9px] flex size-4 items-center justify-center rounded-full bg-emerald-600 text-[10px] leading-none font-bold text-white ring-2 ring-white dark:ring-zinc-900">
                    ✓
                  </span>
                ) : (
                  <span aria-hidden="true" className={`absolute top-1.5 -left-[7px] size-3 rounded-full ring-2 ring-white dark:ring-zinc-900 ${DOT[item.kind] ?? "bg-zinc-400"}`} />
                )}
                <div className={`flex gap-3 ${item.done ? "opacity-60" : ""}`}>
                  {onCheck && (
                    <input
                      type="checkbox"
                      checked={item.done === true}
                      onChange={() => onCheck(item)}
                      aria-label={`${item.done ? "Cofnij odhaczenie" : "Zrobione"}: ${item.title}`}
                      title={item.done ? "Cofnij odhaczenie" : "Zrobione — trwający punkt kończy się teraz, inne dostają tylko znak"}
                      className="mt-0.5 size-4 shrink-0 cursor-pointer"
                    />
                  )}
                  {dnd && source && (
                    <span className="-ml-3 w-3">
                      <DragHandle onStart={(event) => dnd.start(item.ref, event)} onEnd={dnd.end} />
                    </span>
                  )}
                  {item.routeStop ? (
                    <span className={`w-28 shrink-0 text-xs font-medium ${item.durationMin > 0 ? "text-zinc-600 dark:text-zinc-400" : "text-amber-700 dark:text-amber-400"}`} title={item.durationMin > 0 ? "Czas postoju doliczony do przejazdu" : "Wpisz czas trwania, żeby doliczył się do przejazdu"}>
                      {routeStopTime(item.durationMin)}
                    </span>
                  ) : (
                    <span className="w-28 shrink-0 font-semibold text-ink tabular-nums dark:text-zinc-100">
                      {item.startLocal}–{item.endLocal}
                      {item.endDate !== day.date ? "+1" : ""}
                      {item.end > item.start && <span className="block text-xs font-normal text-zinc-500" title="Czas od początku do końca punktu">{formatMinutes((item.end - item.start) / 60_000)}</span>}
                    </span>
                  )}
                  <span>
                    {n !== undefined && (
                      <button
                        onClick={() => onSelect(item.ref)}
                        title="Pokaż na mapie"
                        aria-label={`${n} — pokaż na mapie`}
                        className="mr-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-sea px-1 align-text-bottom text-[10px] font-semibold text-white">
                        {n}
                      </button>
                    )}
                    {source && (
                      <span aria-hidden="true" className="mr-1.5">
                        {itemIcon(doc, source)}
                      </span>
                    )}
                    {itemBase && (!guidedOnly || guided?.includes(item.ref)) ? (
                      <Link href={`${itemBase}${encodeURIComponent(item.ref)}`} title="Szczegóły i opis miejsca" {...routeHover(item.ref)} className="font-medium hover:text-sea hover:underline">
                        {item.title}
                      </Link>
                    ) : (
                      <span {...routeHover(item.ref)} className="font-medium">{item.title}</span>
                    )}
                    {source && <RouteLink doc={doc} item={source} />}
                    {item.kind !== "lodging" && guided?.includes(item.ref) &&
                      (itemBase ? (
                        <Link href={`${itemBase}${encodeURIComponent(item.ref)}`} title="Opis miejsca gotowy — otwórz" aria-label="Opis miejsca" className="btn-mini btn-icon ml-1.5">
                          <ArticleIcon className="size-3.5" />
                        </Link>
                      ) : (
                        <span title="Opis miejsca gotowy" aria-label="Opis miejsca gotowy" className="ml-1.5 inline-flex align-middle text-sea dark:text-teal-300">
                          <ArticleIcon className="size-3.5" />
                        </span>
                      ))}
                    {(() => {
                      // Ocena miejsca punktu (przejazd: cel) z pamięci miejsc — przejście do „Miejsc”, gdzie się głosuje.
                      const placeRef = source?.leg?.toPlaceRef ?? source?.placeRef;
                      const memory = placeRef === undefined ? undefined : placeMemories?.[placeRef];
                      return memory === undefined || tripId === undefined ? null : <MemoryBadge memory={memory} href={`/trips/${tripId}/places?miejsce=${encodeURIComponent(placeRef!)}&wroc=${encodeURIComponent(`/trips/${tripId}/plan?day=${dayRef}`)}`} />;
                    })()}
                    {/* Punkt bez dopisków: przycisk dodania; z dopiskami — „dopiski…” pod wierszem. */}
                    {memos && source && itemMemos(memos.list, source).length === 0 && (
                      <button type="button" onClick={() => memos.open(memoSubjectOf(source))} title="PIN do drzwi, kod do skrzynki, dokładny adres, numer pokoju, telefon" className="btn-mini ml-1.5 align-middle">
                        📝 dopisek
                      </button>
                    )}
                    {photos && source && (
                      <button
                        type="button"
                        onClick={() => photos.open(source.ref)}
                        title={photos.list[source.ref]?.length ? `Zdjęcia przy punkcie: ${photos.list[source.ref]!.length} — dodaj kolejne` : "Dodaj zdjęcia do punktu (wpis w „Dzienniku”)"}
                        className="btn-mini ml-1.5 align-middle">
                        📷{photos.list[source.ref]?.length ? ` ${photos.list[source.ref]!.length}` : " +"}
                      </button>
                    )}
                    {/* Rodzaj punktu mówi ikona przed tytułem; nazwa rodzaju tylko gdy ikony nie ma. */}
                    <span className="text-zinc-500">
                      {source === undefined ? ` · ${ITEM_KIND[item.kind]}` : ""}
                      {place && place !== item.title ? ` · ${place}` : ""}
                      {item.driftMin > 15 && item.statedLocal ? ` · plan mówi ${item.statedLocal}, wychodzi +${item.driftMin} min` : ""}
                    </span>
                    {options?.pulled?.some((each) => each.itemRef === item.ref) && <span title="Wstawione z puli w terenie („Z puli w pobliżu” na telefonie)" className="ml-2 rounded bg-sky-100 px-1 text-xs text-sky-900 dark:bg-sky-950 dark:text-sky-200">z puli · w terenie</span>}
                    {(() => {
                      const delay = field.delays.find((each) => each.itemRef === item.ref);
                      return delay ? (
                        <span title="„Zostajemy dłużej” w terenie na telefonie" className="ml-2 rounded bg-amber-100 px-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                          {delay.minutes > 0 ? "+" : ""}
                          {delay.minutes} min · w terenie
                        </span>
                      ) : null;
                    })()}
                    {item.done && (
                      <span title="Odhaczone w terenie na telefonie" className="ml-2 rounded bg-emerald-100 px-1 text-xs font-semibold text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
                        ✓ zrobione{(() => {
                          const done = field.done.find((each) => each.itemRef === item.ref);
                          // Zakończone „✓ Zrobione” — o tej godzinie; samo odhaczenie na liście — bez godziny.
                          return done === undefined || done.asPlanned ? "" : ` ${hm(done.at, day.tz)}`;
                        })()}
                      </span>
                    )}
                    {offMap && (
                      <span title="Miejsce bez współrzędnych — nie ma go na mapie i nie policzy się do niego trasy" className="ml-2 rounded bg-amber-100 px-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                        brak na mapie
                      </span>
                    )}
                    {offMap && onPin && source?.placeRef && <PinButton onClick={() => onPin(source.placeRef!, places.get(source.placeRef!)?.name ?? item.title)} />}
                    {(() => {
                      const marks = extras.get(item.ref);
                      if (marks === undefined) return null;
                      return (
                        <>
                          {marks.near.length > 0 && (
                            <button type="button" onClick={showExtras} title={`Po drodze i w pobliżu: ${marks.near.map((each) => each.title).join(", ")}`} className="btn-mini ml-1.5">
                              ★ +{marks.near.length} w pobliżu
                            </button>
                          )}
                          {marks.swaps.length > 0 && (
                            <button type="button" onClick={showExtras} title={`Gdy ten punkt wypadnie: ${marks.swaps.map((each) => each.title).join(", ")}`} className="btn-mini ml-1.5">
                              ⇄ zamiennik
                            </button>
                          )}
                        </>
                      );
                    })()}
                    {(() => {
                      const tasks = itemTasks.get(item.ref);
                      if (tasks === undefined || tripId === undefined) return null;
                      const open = tasks.filter((task) => task.status === "open").length;
                      return (
                        <Link
                          href={itemTasksHref(tripId, item.ref)}
                          title={`Zadania: ${tasks.map((task) => `${task.title}${task.status === "done" ? " ✓" : ""}`).join(", ")}`}
                          aria-label={`Zadania punktu (${tasks.length})`}
                          className="btn-mini ml-1.5 align-middle">
                          <ListIcon className="size-3.5" />
                          {open > 0 ? open : "✓"}
                        </Link>
                      );
                    })()}
                  </span>
                </div>
                {flightText && (
                  <p className="ml-31 text-xs font-semibold text-sea dark:text-teal-300">
                    ✈ {flightText}
                    {openBooking && flight === booking && <BookingButton onClick={openBooking} />}
                  </p>
                )}
                {booking && flight !== booking && (
                  <p className={`ml-31 text-xs ${booking.status === "cancelled" ? "text-amber-600" : "text-zinc-500"}`}>
                    {booking.status === "cancelled" ? (
                      <span title="Ta rezerwacja jest anulowana: usuń ją w „Rezerwacjach” (odepnie się od punktów) albo zmień jej status">
                        Rezerwacja anulowana: <span className="line-through">{booking.title}</span>
                      </span>
                    ) : (
                      <>Rezerwacja: {booking.title}</>
                    )}
                    {booking.confirmationCode ? ` · kod ${booking.confirmationCode}` : ""}
                    {openBooking && <BookingButton onClick={openBooking} />}
                    {actions && source?.bookingRef === undefined && source?.leg?.ticketBookingRef === booking.ref && (
                      <button onClick={() => actions.edit(unlinkTicket(doc, item.ref, booking.ref))} title="Przejazd przestaje korzystać z tego biletu; rezerwacja zostaje" className="btn-mini btn-mini-danger ml-1.5">
                        odepnij bilet
                      </button>
                    )}
                  </p>
                )}
                {leg && <p className="ml-31 text-xs text-zinc-500">{leg}</p>}
                <EndPointLine doc={doc} item={item} weather={endWeather?.[item.ref]} />
                {routeStopsLabel(item) && <p className="ml-31 text-xs font-medium text-zinc-600 dark:text-zinc-400">{routeStopsLabel(item)}</p>}
                {photos && source && photos.list[source.ref] !== undefined && (
                  <div className="ml-31">
                    <PhotoStrip photos={photos.list[source.ref]!} onOpen={(index) => photos.view(source.ref, index)} />
                  </div>
                )}
                {memos && source && (
                  <div className="ml-31">
                    <MemoLines
                      memos={itemMemos(memos.list, source)}
                      onOpen={() => memos.open(memoSubjectOf(source))}
                    />
                  </div>
                )}
                {warnings.map((warning, index) => (
                  <p key={index} className={`ml-31 text-xs ${warning.severity === "hard" ? "msg-error" : "text-amber-600"}`}>
                    {warning.severity === "hard" ? "⚠ " : "· "}
                    {warning.message}
                  </p>
                ))}
                {actions && source && (
                  <div className="ml-31 flex min-w-0 flex-wrap items-center gap-1 text-xs text-zinc-500">
                    <button onClick={() => actions.move(item.ref, -1)} aria-label="Wyżej" className="px-1 hover:text-zinc-900 dark:hover:text-zinc-100">
                      ↑
                    </button>
                    <button onClick={() => actions.move(item.ref, 1)} aria-label="Niżej" className="px-1 hover:text-zinc-900 dark:hover:text-zinc-100">
                      ↓
                    </button>
                    <IconAction kind="edit" onClick={() => setEditing(editing === item.ref ? null : item.ref)} />
                    <IconAction kind="remove"
                      onClick={() => window.confirm(`Usunąć „${item.title}” z planu?`) && actions.remove(item.ref)} />
                    <button onClick={() => actions.moveTo(item.ref, null)} title="Zdejmij z dnia, ale zachowaj w puli: później wstawisz go do dowolnego dnia" className="btn-mini">
                      → do puli
                    </button>
                    <MoveSelect doc={doc} current={dayRef} onMove={(target) => actions.moveTo(item.ref, target)} />
                    {source.leg !== undefined && source.bookingRef === undefined && source.leg.ticketBookingRef === undefined && ticketBookings(doc).length > 0 && (
                      <TicketSelect doc={doc} onPick={(bookingRef) => actions.edit(linkTicket(doc, item.ref, bookingRef))} />
                    )}
                    {item.routeStop ? (
                      <button onClick={() => actions.edit(setRouteStop(doc, item.ref, false, options))} title="Punkt wraca do zwykłej kolejności dnia" className="btn-mini">
                        wyjmij z trasy
                      </button>
                    ) : (
                      routeStopTarget(doc, item.ref, options) && (
                        <button onClick={() => actions.edit(setRouteStop(doc, item.ref, true, options))} title={`Atrakcja po drodze: jej czas doliczy się do przejazdu „${routeStopTarget(doc, item.ref, options)!.title}”`} className="btn-mini">
                          ↳ postój w trasie
                        </button>
                      )
                    )}
                    {source.kind === "meal" && <MealLink doc={doc} itemRef={item.ref} options={options} onEdit={actions.edit} />}
                    {onRules && <ItemVariants doc={doc} dayRef={dayRef} itemRef={item.ref} onRules={onRules} />}
                  </div>
                )}
                {actions && source && editing === item.ref && (
                  <>
                    <ItemEditor
                      item={source}
                      transitNow={isTransit(doc, source)}
                      tickets={ticketChoices(doc, source)}
                      onCancel={() => setEditing(null)}
                      onSave={(patch) => {
                        actions.update(item.ref, patch);
                        setEditing(null);
                      }}
                    />
                    <ItemPlaceEditor key={source.placeRef ?? "brak"} tripId={tripId} doc={doc} item={source} onEdit={actions.edit} />
                  </>
                )}
              </li>
              {marks
                .filter((mark) => mark.afterItemRef === item.ref)
                .map((mark) =>
                  mark.kind === "gap" ? <GapLine key={`gap-${mark.at}`} from={mark.from} to={mark.to} minutes={mark.minutes} /> : <SunLine key={mark.kind} kind={mark.kind} time={mark.time} />,
                )}
              </Fragment>
            );
          })}
          {/* Nocleg na koniec dnia (baza dnia / rezerwacja tej nocy) — na mapie fioletowa pinezka. */}
          {lodging && (
            <li id={`item-${LODGING_STOP}`} className={`relative flex flex-col border-l-2 border-zinc-200 pb-1.5 pl-4 dark:border-zinc-800 ${selected === LODGING_STOP ? "rounded-r bg-signal/10" : ""}`}>
              <span aria-hidden="true" className="absolute top-1.5 -left-[7px] size-3 rounded-full bg-indigo-500 ring-2 ring-white dark:ring-zinc-900" />
              <div className="flex gap-3">
                <span className="w-28 shrink-0 font-semibold text-ink tabular-nums dark:text-zinc-100">{lodging.booking?.checkInFrom ? `od ${lodging.booking.checkInFrom}` : ""}</span>
                <span>
                  {numbers?.[LODGING_STOP] !== undefined && (
                    <button
                      onClick={() => onSelect(LODGING_STOP)}
                      title="Pokaż na mapie"
                      aria-label={`${numbers[LODGING_STOP]} — pokaż nocleg na mapie`}
                      className="mr-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-indigo-500 px-1 align-text-bottom text-[10px] font-semibold text-white">
                      {numbers[LODGING_STOP]}
                    </button>
                  )}
                  <span aria-hidden="true" className="mr-1.5">
                    🛏️
                  </span>
                  <span className="font-medium">Nocleg: {lodging.name}</span>
                  <span className="text-zinc-500">
                    {lodging.booking && lodging.booking.title !== lodging.name ? ` · ${lodging.booking.title}` : ""}
                    {lodging.booking?.code ? ` · kod ${lodging.booking.code}` : ""}
                  </span>
                  {lodging.booking !== undefined && onBooking !== null && <BookingButton onClick={() => onBooking(lodging.booking!.ref)} />}
                  {tripId !== undefined && lodging.placeRef !== undefined && (
                    <PlaceLink tripId={tripId} place={{ ref: lodging.placeRef, name: lodging.name }} className="btn-mini btn-icon ml-1.5" />
                  )}
                  {!lodging.onMap && (
                    <span title="Miejsce noclegu bez współrzędnych — „Uzupełnij współrzędne miejsc” albo własna pinezka" className="ml-2 rounded bg-amber-100 px-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                      brak na mapie
                    </span>
                  )}
                  {!lodging.onMap && onPin && lodging.placeRef && <PinButton onClick={() => onPin(lodging.placeRef!, lodging.name)} />}
                  {memos && lodgingTarget !== null && memosFor(memos.list, lodgingTarget).length === 0 && (
                    <button type="button" onClick={() => memos.open({ target: lodgingTarget, title: `Nocleg: ${lodging.name}` })} title="PIN do drzwi, kod do skrzynki, dokładny adres, telefon do gospodarza" className="btn-mini ml-1.5">
                      📝 dopisek
                    </button>
                  )}
                </span>
              </div>
              {memos && lodgingTarget !== null && (
                <div className="ml-31">
                  <MemoLines memos={memosFor(memos.list, lodgingTarget)} onOpen={() => memos.open({ target: lodgingTarget, title: `Nocleg: ${lodging.name}` })} />
                </div>
              )}
            </li>
          )}
          {dnd?.dragging && (
            <li
              onDragOver={(event) => dnd.hover({ dayRef }, event)}
              onDrop={(event) => dnd.drop({ dayRef }, event)}
              className={`rounded border-2 border-dashed px-3 py-2 text-center text-xs ${dnd.over?.dayRef === dayRef && dnd.over.nextRef === undefined ? "border-sea bg-sea-light/40 text-sea dark:bg-sea/10" : "border-zinc-300 text-zinc-500 dark:border-zinc-700"}`}>
              Upuść na koniec dnia
            </li>
          )}
        </ol>
      )}

      {schedule?.warnings
        .filter((warning) => warning.itemRef === undefined)
        .map((warning, index) => (
          <p key={index} className={`text-xs ${warning.severity === "hard" ? "msg-error" : "text-amber-600"}`}>
            {warning.severity === "hard" ? "⚠ " : "· "}
            {warning.message}
          </p>
        ))}

      <DayStartField dayRef={dayRef} value={day.dayStart} onRules={onRules} />
      <DayEndField dayRef={dayRef} value={day.dayEnd} onRules={onRules} />
      <DayScenariosField dayRef={dayRef} on={hasScenarios(day)} onRules={onRules} />

      {schedule && <DayConstraints doc={doc} dayRef={dayRef} items={schedule.items} warnings={schedule.warnings} onRules={onRules} />}

      {actions && <AddItemForm onAdd={(fields) => actions.add(dayRef, fields)} />}

      {cuts.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">Co wyciąć, żeby dzień się spiął (scenariusz pesymistyczny):</p>
          <ul className="ml-4 list-disc text-zinc-600 dark:text-zinc-400">
            {cuts.map((cut) => (
              <li key={cut.itemRef}>
                {cut.title} — zwalnia {cut.freesMin} min{cut.resolves ? " (wystarczy)" : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      <DayNotes doc={doc} dayRef={dayRef} onRules={onRules} />
    </section>
    {/* Osobne, zwijane karty pod dniem. */}
    <DayStats doc={doc} dayRef={dayRef} schedule={schedule} active={active} />
    <DayExtras
      doc={doc}
      dayRef={dayRef}
      tripId={tripId ?? ""}
      schedule={schedule ?? null}
      onEdit={actions?.edit ?? null}
      onRules={onRules}
      canFind={extrasAi && tripId !== undefined}
      selected={selected}
      onSelect={onSelect}
    />
    </>
  );
}

/**
 * „W terenie” — co grupa zgłosiła z telefonu w tym dniu (po synchronizacji): wybrane warianty,
 * pominięte punkty (silnik ich już nie liczy, więc nie ma ich na osi), opóźnienia, „zrobione”
 * i punkty z puli. Godziny na osi są już przeliczone z tymi zdarzeniami, jak na telefonie.
 */
function FieldSummary({ field, tz }: { field: FieldLog; tz: string }) {
  const lines = [
    ...field.variants.map((each) => `${each.group}: wybrano „${each.variant}”`),
    field.skipped.length > 0 ? `pominięte: ${field.skipped.map((each) => each.title).join(", ")}` : null,
    field.delays.length > 0 ? `zostali dłużej: ${field.delays.map((each) => `${each.title} (${each.minutes > 0 ? "+" : ""}${each.minutes} min)`).join(", ")}` : null,
    // Odhaczone na liście bez zmiany godzin: chwila kliknięcia nic nie mówi o punkcie, więc bez godziny.
    field.done.length > 0 ? `zrobione: ${[...field.done].sort((a, b) => a.at - b.at).map((each) => (each.asPlanned ? each.title : `${each.title} (${hm(each.at, tz)})`)).join(", ")}` : null,
    field.pulled.length > 0 ? `z puli: ${field.pulled.map((each) => each.title).join(", ")}` : null,
  ].filter((line) => line !== null);
  return (
    <div className="rounded-xl border border-sea/40 bg-sea/5 px-3 py-2 text-sm">
      <p className="font-semibold text-sea dark:text-teal-300">📱 W terenie (z telefonu)</p>
      <ul className="ml-4 list-disc text-zinc-700 dark:text-zinc-300">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-zinc-500">Godziny w planie dnia są już przeliczone z tymi zmianami.</p>
    </div>
  );
}
