import { type AiClient, type AiUsage, askStructured } from '@expeditionplan/ai';
import {
  BOOKING_KIND,
  BOOKING_STATUS,
  BookingCheck,
  bookingTimesText,
  bookingWhen,
  type CheckSkip,
  FLIGHT_STATUS,
  flightDiff,
  flightDiffLines,
  type FlightLookup,
  type FlightTarget,
  itemsOfBooking,
  parseFlightStatus,
  scheduleChange,
  setBookingTimes,
  type StoredBookingCheck,
  type TripDocument,
} from '@expeditionplan/core';
import { z } from 'zod';

import { SYSTEM } from './prompts.ts';
import { reviewContext } from './review.ts';
import { applyPatch } from './tune.ts';

/**
 * „Sprawdź rezerwacje” (strona dostrajania): czy rezerwacje z planu są aktualne. Fakty zbiera kod — stan lotu
 * z AeroDataBox (rozkład, opóźnienie, odwołanie), tekst strony wydarzenia z linku rezerwacji, wiadomość wklejona
 * przez człowieka — a AI porównuje je z planem i proponuje łatki (godziny punktów rezerwacji i skutki w tym dniu).
 * Zmianę rozkładu w samej rezerwacji dokłada kod, z danych przewoźnika. Do planu trafia tylko to, co człowiek zastosuje.
 */

type Doc = TripDocument;

const schemaOf = (schema: z.ZodType) => JSON.stringify(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));

/** Bramka RapidAPI (darmowy plan „Basic”); bezpośrednie `https://api.aerodatabox.com/` ma inny nagłówek klucza. */
export const AERODATABOX_RAPIDAPI = 'https://aerodatabox.p.rapidapi.com/';
/** Plan Basic pozwala na 1 zapytanie na sekundę. */
const FLIGHT_GAP_MS = 1_100;

export type FlightApi = { key: string; url?: string };

/**
 * Stan jednego lotu z AeroDataBox (`/flights/number/{numer}/{data}`, TIER 2 = 2 jednostki). `null`, gdy usługa
 * nie zna takiego lotu (204). Błąd ma treść do pokazania.
 */
export async function fetchFlightStatus(target: FlightTarget, api: FlightApi, fetchFn: typeof fetch = fetch): Promise<unknown> {
  const base = new URL(api.url?.trim() || AERODATABOX_RAPIDAPI);
  const url = new URL(`flights/number/${encodeURIComponent(target.number.replace(/\s+/g, ''))}/${target.date}`, base);
  url.searchParams.set('dateLocalRole', target.role);
  url.searchParams.set('withAircraftImage', 'false');
  url.searchParams.set('withLocation', 'false');
  const headers: Record<string, string> =
    base.hostname === 'api.aerodatabox.com' ? { 'X-Api-Key': api.key } : { 'X-RapidAPI-Key': api.key, 'X-RapidAPI-Host': base.hostname };
  const response = await fetchFn(url, { headers: { ...headers, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (response.status === 204 || response.status === 404) return null;
  if (response.status === 401 || response.status === 403) throw new Error('AeroDataBox odrzucił klucz (AERODATABOX_API_KEY).');
  if (response.status === 429) throw new Error('wyczerpany limit zapytań AeroDataBox — spróbuj później.');
  if (response.status === 400) throw new Error('AeroDataBox nie przyjął numeru albo daty (data może wykraczać poza zakres planu).');
  if (!response.ok) throw new Error(`AeroDataBox odpowiedział ${response.status}.`);
  return response.json();
}

/** Loty po kolei (limit 1/s): każdy ze stanem albo powodem braku. Błąd klucza albo limitu przerywa resztę. */
export async function lookupFlights(
  doc: Doc,
  targets: readonly FlightTarget[],
  api: FlightApi,
  deps: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<FlightLookup[]> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const results: FlightLookup[] = [];
  let stop: string | null = null;
  for (const [index, target] of targets.entries()) {
    const base = { bookingRef: target.bookingRef, number: target.number, date: target.date };
    if (stop !== null) {
      results.push({ ...base, problem: stop });
      continue;
    }
    if (index > 0) await sleep(FLIGHT_GAP_MS);
    const booking = doc.bookings.find((each) => each.ref === target.bookingRef)!;
    try {
      const json = await fetchFlightStatus(target, api, deps.fetch);
      const fact = json === null ? null : parseFlightStatus(json, booking, target);
      results.push(fact === null ? { ...base, problem: 'AeroDataBox nie zna tego lotu w tym dniu — sprawdź numer i datę.' } : { ...base, fact });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      results.push({ ...base, problem: message });
      if (/klucz|limit/.test(message)) stop = message;
    }
  }
  return results;
}

export type BookingPage = { bookingRef: string; url: string; text?: string; problem?: string };

/** Ile tekstu strony dostaje model (godzina wydarzenia jest zwykle na górze). */
const PAGE_TEXT_LIMIT = 8_000;

/** Fakty dla modelu: przegląd dni planu, sprawdzane rezerwacje z punktami i to, co o nich wiadomo. */
export function bookingCheckContext(doc: Doc, locked: ReadonlySet<string>, facts: { flights: readonly FlightLookup[]; pages: readonly BookingPage[]; pasted: string; today: string }) {
  const base = reviewContext(doc, locked);
  const checked = new Set([...facts.flights.map((each) => each.bookingRef), ...facts.pages.map((each) => each.bookingRef)]);
  const days = new Map(doc.days.map((day, index) => [day.ref, `Dzień ${index + 1} (${day.date})`]));
  const describe = (ref: string) => {
    const booking = doc.bookings.find((each) => each.ref === ref)!;
    return {
      ref,
      kind: BOOKING_KIND[booking.kind] ?? booking.kind,
      title: booking.title,
      status: BOOKING_STATUS[booking.status] ?? booking.status,
      when: bookingWhen(booking) || undefined,
      ...(booking.start ? { startZone: booking.start.tz } : {}),
      ...(booking.end ? { endZone: booking.end.tz } : {}),
      items: itemsOfBooking(doc, ref).map((item) => ({
        ref: item.ref,
        title: item.title,
        day: item.dayRef ? days.get(item.dayRef) : 'pula',
        ...(item.time ? { time: item.time } : {}),
        ...(item.durationMin !== undefined ? { durationMin: item.durationMin } : {}),
        ...(item.leg?.durationMin !== undefined ? { legMin: item.leg.durationMin } : {}),
        ...(locked.has(item.ref) ? { editedByHand: true } : {}),
      })),
    };
  };
  return {
    today: facts.today,
    days: base.days,
    flights: facts.flights.map((lookup) => {
      const booking = doc.bookings.find((each) => each.ref === lookup.bookingRef)!;
      return {
        booking: describe(lookup.bookingRef),
        number: lookup.number,
        ...(lookup.fact
          ? {
              status: FLIGHT_STATUS[lookup.fact.status] ?? lookup.fact.status,
              source: lookup.fact.live ? 'AeroDataBox, dane na żywo' : 'AeroDataBox, rozkład',
              compared: flightDiffLines(booking, lookup.fact),
              ...(scheduleChange(booking, lookup.fact) ? { scheduleChanged: true } : {}),
            }
          : { problem: lookup.problem ?? 'brak danych' }),
      };
    }),
    pages: facts.pages.map((page) => ({
      booking: describe(page.bookingRef),
      url: page.url,
      ...(page.text ? { text: page.text.slice(0, PAGE_TEXT_LIMIT) } : { problem: page.problem ?? 'nie odczytano' }),
    })),
    ...(facts.pasted.trim() ? { pasted: facts.pasted.trim(), otherBookings: doc.bookings.filter((each) => !checked.has(each.ref) && each.status !== 'cancelled' && each.status !== 'idea').map((each) => describe(each.ref)) } : {}),
  };
}

export function bookingCheckPrompt(doc: Doc, locked: ReadonlySet<string>, facts: Parameters<typeof bookingCheckContext>[2]): string {
  return [
    'Sprawdzenie, czy rezerwacje z planu są aktualne. Kod zebrał fakty: stan lotów z AeroDataBox (`flights`), tekst stron wydarzeń i biletów (`pages`) i ewentualnie wiadomość wklejoną przez organizatora (`pasted`, np. mail od przewoźnika). Porównaj je z rezerwacjami i planem dnia, a gdzie coś się zmieniło — zaproponuj zmiany w planie.',
    '',
    'Zasady:',
    '1. Tylko fakty z `flights`, `pages` i `pasted`. Nie zgaduj godzin ani stanów; gdy strona nie podaje jasno daty i godziny tego wydarzenia albo fakt się nie wczytał (`problem`), stan to `unknown`, bez propozycji.',
    '2. `bookings`: jeden wpis na każdą rezerwację z `flights` i `pages` oraz na rezerwację z `otherBookings`, której dotyczy `pasted` — pozostałych `otherBookings` nie oceniasz, bo nic o nich nie wiadomo. `state`: `ok` = zgadza się z rezerwacją, `changed` = inna godzina albo data, `cancelled` = odwołane, `unknown` = nie wiadomo. `detail` 1–2 zdania z konkretnymi godzinami („wylot 10:30 zamiast 09:45, przylot 13:20”).',
    '3. Propozycje (`suggestions`) tylko przy `changed`. Przesuń godziny punktów tej rezerwacji (`booking.items`, operacja `set_field` z `field: start`, godzina lokalna w strefie punktu — `time.tz`, a bez niej strefa dnia) i, jeśli to potrzebne, czas lotu (`set_leg` z `durationMin`). Potem skutki w tym dniu: dojazd na lotnisko i odprawa przy wcześniejszym wylocie, odbiór auta, transfer, zameldowanie i kolacja przy późniejszym przylocie, punkty, które przestają się mieścić (`remove_item` z `toPool: true` albo `move_item`). Każda propozycja dotyczy jednej rezerwacji (`bookingRef`) i musi dać się zastosować sama.',
    '4. Przy lotach z `flights` godzin samej rezerwacji nie zmieniasz — nowy rozkład (`scheduleChanged`) zapisze w rezerwacji kod. Gdy zmianę podaje `pages` albo `pasted`, propozycja tej rezerwacji MUSI mieć `newBookingTimes` z nowymi godzinami rezerwacji (`start` = wylot / początek, `end` = przylot / koniec; data i godzina lokalna, tylko to, co fakt podaje) — bez tego rezerwacja zostałaby ze starą godziną.',
    '5. Zmiana do 15 minut: `changed`, ale propozycja tylko wtedy, gdy coś w dniu przestaje się zgadzać (stała godzina, zapas przed odprawą).',
    '6. Odwołany lot albo wydarzenie: `cancelled` i w `detail` co zrobić (kontakt z przewoźnikiem, zwrot); nie wymyślaj zastępczego lotu ani terminu. Plan B (`add_variant`) tylko, gdy fakty podają nowy termin.',
    '7. Punkty z `editedByHand` organizator zmieniał ręcznie: dla punktów tej rezerwacji wolno zaproponować nową godzinę (to fakt od przewoźnika), innych takich punktów nie ruszaj.',
    '8. Klucze (`ref`) tylko z planu. `summary` 2–3 zdania. Piszesz po polsku, rzeczowo.',
    '',
    'JSON Schema odpowiedzi:',
    schemaOf(BookingCheck),
    '',
    'Plan i fakty:',
    JSON.stringify(bookingCheckContext(doc, locked, facts), null, 1),
  ].join('\n');
}

/**
 * Wynik do zapisu: numery propozycji (`b1`…), bez kluczy, których nie ma w planie, stan lotów z kodu zamiast z AI
 * (liczby są pewne), a zmiana rozkładu dopięta do pierwszej propozycji tej rezerwacji albo jako osobna propozycja.
 */
export function finishBookingCheck(
  doc: Doc,
  check: BookingCheck,
  facts: { flights: readonly FlightLookup[]; pages: readonly BookingPage[]; skipped: readonly CheckSkip[]; pasted: string },
): StoredBookingCheck {
  const bookings = new Map(doc.bookings.map((booking) => [booking.ref, booking]));
  // Ocena tylko tam, gdzie był fakt: rezerwacja sprawdzana albo taka, której dotyczy zmiana z wklejonej wiadomości.
  const checked = new Set([...facts.flights.map((each) => each.bookingRef), ...facts.pages.map((each) => each.bookingRef), ...check.suggestions.flatMap((each) => (each.bookingRef ? [each.bookingRef] : []))]);
  const states = check.bookings.filter((each) => bookings.has(each.bookingRef) && (checked.has(each.bookingRef) || each.state === 'changed' || each.state === 'cancelled'));
  for (const lookup of facts.flights) {
    const booking = bookings.get(lookup.bookingRef)!;
    const entry = states.find((each) => each.bookingRef === lookup.bookingRef);
    const state = lookup.fact === undefined ? 'unknown' : flightDiff(booking, lookup.fact).cancelled ? 'cancelled' : flightDiff(booking, lookup.fact).changed ? 'changed' : 'ok';
    const detail = lookup.fact === undefined ? (lookup.problem ?? 'Brak danych o locie.') : flightDiffLines(booking, lookup.fact).join('; ');
    if (entry === undefined) states.push({ bookingRef: lookup.bookingRef, state, detail });
    else entry.state = state;
  }
  const flightRefs = new Set(facts.flights.map((each) => each.bookingRef));
  const suggestions: StoredBookingCheck['check']['suggestions'] = check.suggestions.map((each, index) => {
    const { bookingRef, newBookingTimes, ...rest } = each;
    const booking = bookingRef === undefined ? undefined : bookings.get(bookingRef);
    // Godziny rezerwacji od AI tylko przy fakcie ze strony albo wiadomości; strefa z rezerwacji, przy lotach decyduje kod.
    const zoned = (time: { date: string; time: string } | undefined, tz: string | undefined) => (time === undefined || tz === undefined ? undefined : { ...time, tz });
    const start = zoned(newBookingTimes?.start, booking?.start?.tz ?? booking?.end?.tz ?? doc.trip.primaryTz);
    const end = zoned(newBookingTimes?.end, booking?.end?.tz ?? booking?.start?.tz ?? doc.trip.primaryTz);
    const times = booking !== undefined && !flightRefs.has(booking.ref) && (start || end) ? { bookingRef: booking.ref, ...(start ? { start } : {}), ...(end ? { end } : {}) } : undefined;
    return { ...rest, id: `b${index + 1}`, ...(booking !== undefined ? { bookingRef: booking.ref } : {}), ...(times ? { bookingTimes: times } : {}) };
  });
  for (const lookup of facts.flights) {
    const booking = bookings.get(lookup.bookingRef)!;
    const update = lookup.fact === undefined ? null : scheduleChange(booking, lookup.fact);
    if (update === null) continue;
    const owner = suggestions.find((each) => each.bookingRef === booking.ref && each.bookingTimes === undefined);
    if (owner !== undefined) owner.bookingTimes = update;
    else
      suggestions.push({
        id: `b${suggestions.length + 1}`,
        bookingRef: booking.ref,
        title: `${lookup.number}: nowy rozkład w rezerwacji`,
        why: `Przewoźnik zmienił rozkład: ${flightDiffLines(booking, lookup.fact!).join('; ')}.`,
        ops: [],
        bookingTimes: update,
      });
  }
  return {
    check: { summary: check.summary, bookings: states, suggestions },
    flights: [...facts.flights],
    pages: facts.pages.map((page) => ({ bookingRef: page.bookingRef, url: page.url, ...(page.problem ? { problem: page.problem } : {}) })),
    skipped: [...facts.skipped],
    pasted: facts.pasted.trim() !== '',
    applied: [],
    dismissed: [],
  };
}

export async function checkBookings(
  doc: Doc,
  locked: ReadonlySet<string>,
  facts: { flights: readonly FlightLookup[]; pages: readonly BookingPage[]; skipped: readonly CheckSkip[]; pasted: string; today: string },
  deps: { client: AiClient; timeoutMs?: number; onUsage?: (usage: AiUsage) => void },
): Promise<StoredBookingCheck> {
  const answer = await askStructured(deps.client, BookingCheck, bookingCheckPrompt(doc, locked, facts), {
    system: SYSTEM,
    maxTokens: 12_000,
    timeoutMs: deps.timeoutMs ?? 80_000,
    label: `${doc.trip.title} rezerwacje`,
    ...(deps.onUsage ? { onUsage: deps.onUsage } : {}),
  });
  return finishBookingCheck(doc, answer.data, facts);
}

/** Propozycje jeszcze nierozstrzygnięte. */
export const pendingBookingSuggestions = (stored: StoredBookingCheck) => stored.check.suggestions.filter((each) => !stored.applied.includes(each.id) && !stored.dismissed.includes(each.id));

/**
 * Punkty zmienione ręcznie, których ta propozycja nie może ruszyć: wszystkie poza punktami jej rezerwacji, gdy
 * zmienia w nich tylko godzinę albo czas (fakt od przewoźnika, zastosowany przez człowieka).
 */
export function bookingSuggestionLocked(doc: Doc, locked: ReadonlySet<string>, suggestion: Pick<StoredBookingCheck['check']['suggestions'][number], 'bookingRef' | 'ops'>): Set<string> {
  if (suggestion.bookingRef === undefined) return new Set(locked);
  const own = new Set(itemsOfBooking(doc, suggestion.bookingRef).map((item) => item.ref));
  const timeOnly = (ref: string) =>
    suggestion.ops.every((op) => !('itemRef' in op) || op.itemRef !== ref || (op.op === 'set_field' && (op.field === 'start' || op.field === 'durationMin')) || (op.op === 'set_leg' && op.from === undefined && op.to === undefined && op.mode === undefined));
  return new Set([...locked].filter((ref) => !(own.has(ref) && timeOnly(ref))));
}

/**
 * Propozycja na planie: najpierw nowy rozkład w rezerwacji, potem łatka (z odblokowaniem z `bookingSuggestionLocked`).
 * Wyniki jak w podglądzie łatki (✓/✗); nic się tu nie zapisuje.
 */
export function applyBookingSuggestion(
  doc: Doc,
  locked: ReadonlySet<string>,
  suggestion: StoredBookingCheck['check']['suggestions'][number],
  newId: () => string,
): { doc: Doc; results: { ok: boolean; text: string }[] } {
  let current = doc;
  const results: { ok: boolean; text: string }[] = [];
  if (suggestion.bookingTimes !== undefined) {
    const next = setBookingTimes(current, suggestion.bookingTimes);
    if (next === null) results.push({ ok: false, text: 'Nie ma już tej rezerwacji.' });
    else {
      current = next;
      results.push({ ok: true, text: bookingTimesText(current, suggestion.bookingTimes) });
    }
  }
  if (suggestion.ops.length > 0) {
    const patched = applyPatch(current, { ops: suggestion.ops, message: suggestion.title }, bookingSuggestionLocked(current, locked, suggestion), newId);
    current = patched.doc;
    results.push(...patched.results.map(({ ok, text }) => ({ ok, text })));
  }
  return { doc: current, results };
}
