import { itemsOfBooking } from './booking-details.ts';
import { addDays, instantToZoned, MINUTE, zonedToInstant } from './engine/time.ts';
import { shortDate } from './format.ts';
import type { BookingTimesUpdate, FlightFact, FlightTime } from './schemas/ai-stages.ts';
import type { TripDocument } from './schemas/trip-document.ts';
import { placeLinks } from './text-links.ts';

/**
 * Sprawdzenie aktualności rezerwacji („Sprawdź rezerwacje” na stronie dostrajania), część bez sieci: które rezerwacje
 * sprawdzić (lot z numerem → AeroDataBox, bilet albo wydarzenie z własną stroną → odczyt strony), odczyt odpowiedzi
 * AeroDataBox, porównanie lotu z rezerwacją i zapis nowego rozkładu w rezerwacji. Sieć i AI są w `planner/src/booking-check.ts`.
 */

type Doc = TripDocument;
type Booking = Doc['bookings'][number];

/** Rezerwacje, które warto sprawdzać: nie pomysły, kandydaci, odwołane ani te, których nie trzeba rezerwować. */
const CHECKED_STATUSES: readonly string[] = ['to_book', 'booked', 'paid', 'unknown'];
/** Rodzaje sprawdzane na własnej stronie (godzina wydarzenia, odjazdu). Nocleg i auto mają swoje potwierdzenia. */
const PAGE_KINDS: readonly string[] = ['ticket', 'activity', 'package', 'other', 'train', 'bus', 'ferry', 'transfer'];
/** Najwyżej tyle lotów i stron na jedno sprawdzenie: darmowy plan AeroDataBox to ok. 200 lotów miesięcznie. */
export const MAX_CHECKED_FLIGHTS = 8;
export const MAX_CHECKED_PAGES = 6;
/** AeroDataBox zna loty do roku naprzód. */
const HORIZON_DAYS = 365;
/** Różnica mniejsza niż tyle minut to nie zmiana. */
export const FLIGHT_CHANGE_MIN = 5;

/** Numer lotu w zapisie „W6 1812” / „LO123”: kod przewoźnika IATA (2 znaki) albo ICAO (3 litery) i 1–4 cyfry. */
const FLIGHT_NUMBER = /\b([A-Z][A-Z0-9]|[0-9][A-Z]|[A-Z]{3})\s?(\d{1,4})\b/;

/** Numer lotu z rezerwacji („W6 1812”): z pola numeru, a bez niego z tytułu. `null`, gdy go nie ma. */
export function flightNumber(booking: Pick<Booking, 'title' | 'flight'>): string | null {
  for (const text of [booking.flight?.number?.toUpperCase(), booking.title]) {
    const match = text === undefined ? null : FLIGHT_NUMBER.exec(text);
    if (match !== null) return `${match[1]} ${match[2]}`;
  }
  return null;
}

export type FlightTarget = { bookingRef: string; number: string; date: string; role: 'Departure' | 'Arrival' };
export type PageTarget = { bookingRef: string; url: string };
export type CheckSkip = { bookingRef: string; reason: string };

/**
 * Co sprawdzić: loty z numerem i datą (od wczoraj do roku naprzód), bilety i wydarzenia z pierwszym linkiem,
 * który wolno czytać (`allowed`: strona własna, nie serwis pośredni — `venueSiteProblem` w planner).
 * Minione rezerwacje pomija bez słowa, resztę bez czego sprawdzić wymienia w `skipped`.
 */
export function bookingCheckTargets(
  doc: Doc,
  today: string,
  allowed: (url: string) => boolean,
): { flights: FlightTarget[]; pages: PageTarget[]; skipped: CheckSkip[] } {
  const flights: FlightTarget[] = [];
  const pages: PageTarget[] = [];
  const skipped: CheckSkip[] = [];
  const places = new Map(doc.places.map((place) => [place.ref, place]));
  const last = addDays(today, HORIZON_DAYS);
  for (const booking of doc.bookings) {
    if (!CHECKED_STATUSES.includes(booking.status)) continue;
    const date = booking.start?.date ?? booking.end?.date;
    if (date === undefined) {
      if (booking.kind === 'flight' || PAGE_KINDS.includes(booking.kind)) skipped.push({ bookingRef: booking.ref, reason: 'brak daty w rezerwacji' });
      continue;
    }
    if ((booking.end?.date ?? date) < addDays(today, -1)) continue;
    if (booking.kind === 'flight') {
      const number = flightNumber(booking);
      if (date > last) skipped.push({ bookingRef: booking.ref, reason: 'lot za ponad rok — dane będą bliżej terminu' });
      else if (number === null) skipped.push({ bookingRef: booking.ref, reason: 'brak numeru lotu (wpisz go w rezerwacji, np. „W6 1812”)' });
      else if (flights.length >= MAX_CHECKED_FLIGHTS) skipped.push({ bookingRef: booking.ref, reason: `sprawdzam najwyżej ${MAX_CHECKED_FLIGHTS} lotów naraz` });
      else flights.push({ bookingRef: booking.ref, number, date, role: booking.start ? 'Departure' : 'Arrival' });
      continue;
    }
    if (!PAGE_KINDS.includes(booking.kind)) continue;
    // Najpierw linki rezerwacji, potem strony miejsc jej punktów (oficjalna strona obiektu, bilety).
    const fromItems = itemsOfBooking(doc, booking.ref).flatMap((item) => {
      const place = item.placeRef === undefined ? undefined : places.get(item.placeRef);
      return place === undefined ? [] : placeLinks(place);
    });
    const url = [...booking.links, ...fromItems].map((link) => link.url).find((each) => !/\.pdf(\?|#|$)/i.test(each) && allowed(each));
    if (url === undefined) skipped.push({ bookingRef: booking.ref, reason: 'brak strony, którą wolno czytać — wklej informację o zmianie ręcznie' });
    else if (pages.length >= MAX_CHECKED_PAGES) skipped.push({ bookingRef: booking.ref, reason: `czytam najwyżej ${MAX_CHECKED_PAGES} stron naraz` });
    else pages.push({ bookingRef: booking.ref, url });
  }
  return { flights, pages, skipped };
}

// ---------------------------------------------------------------------------------------------
// Odpowiedź AeroDataBox (`GET /flights/number/{numer}/{data}`, tablica `FlightContract`)
// ---------------------------------------------------------------------------------------------

type AdbTime = { local?: unknown; utc?: unknown } | null | undefined;
type AdbMove = {
  airport?: { iata?: unknown; name?: unknown; shortName?: unknown; municipalityName?: unknown; timeZone?: unknown } | null;
  scheduledTime?: AdbTime;
  revisedTime?: AdbTime;
  terminal?: unknown;
  gate?: unknown;
  quality?: unknown;
} | null;
type AdbFlight = { number?: unknown; status?: unknown; codeshareStatus?: unknown; lastUpdatedUtc?: unknown; departure?: AdbMove; arrival?: AdbMove };

const str = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

/** „2026-12-07 10:30+01:00” (czas lokalny lotniska) → data, godzina i strefa lotniska. */
function adbTime(time: AdbTime, tz: string | undefined): FlightTime | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(str(time?.local) ?? '');
  if (match === null || tz === undefined) return undefined;
  return { date: match[1]!, time: match[2]!, tz };
}

function adbEnd(move: AdbMove | undefined, fallbackTz: string | undefined): FlightFact['departure'] {
  const airport = move?.airport ?? undefined;
  const tz = str(airport?.timeZone) ?? fallbackTz;
  const name = str(airport?.shortName) ?? str(airport?.municipalityName) ?? str(airport?.name);
  const iata = str(airport?.iata);
  const scheduled = adbTime(move?.scheduledTime, tz);
  const revised = adbTime(move?.revisedTime, tz);
  return {
    ...(name || iata ? { airport: [name, iata].filter(Boolean).join(' ') } : {}),
    ...(scheduled ? { scheduled } : {}),
    ...(revised ? { revised } : {}),
    ...(str(move?.terminal) ? { terminal: str(move?.terminal) } : {}),
    ...(str(move?.gate) ? { gate: str(move?.gate) } : {}),
  };
}

/**
 * Lot z odpowiedzi AeroDataBox dla rezerwacji: ten, którego wylot (albo przylot przy `Arrival`) wypada w dniu
 * rezerwacji, obsługiwany przez przewoźnika zamiast kodu partnera. `null`, gdy w odpowiedzi nie ma lotu.
 */
export function parseFlightStatus(json: unknown, booking: Pick<Booking, 'start' | 'end'>, target: Pick<FlightTarget, 'number' | 'date' | 'role'>): FlightFact | null {
  const list = (Array.isArray(json) ? json : json && typeof json === 'object' ? [json] : []) as AdbFlight[];
  const facts = list.map((flight) => {
    const departure = adbEnd(flight.departure, booking.start?.tz);
    const arrival = adbEnd(flight.arrival, booking.end?.tz);
    const quality = [flight.departure?.quality, flight.arrival?.quality].flatMap((each) => (Array.isArray(each) ? each : []));
    const fact: FlightFact = {
      number: str(flight.number) ?? target.number,
      status: str(flight.status) ?? 'Unknown',
      departure,
      arrival,
      live: quality.includes('Live') || departure.revised !== undefined || arrival.revised !== undefined,
      ...(str(flight.lastUpdatedUtc) ? { updatedUtc: str(flight.lastUpdatedUtc) } : {}),
    };
    const day = (target.role === 'Departure' ? departure.scheduled : arrival.scheduled)?.date;
    return { fact, sameDay: day === target.date, operator: flight.codeshareStatus !== 'IsCodeshared' };
  });
  const best = facts.find((each) => each.sameDay && each.operator) ?? facts.find((each) => each.sameDay) ?? facts[0];
  return best?.fact ?? null;
}

// ---------------------------------------------------------------------------------------------
// Porównanie z rezerwacją
// ---------------------------------------------------------------------------------------------

const instant = (time: { date: string; time?: string | undefined; tz: string }) => (time.time === undefined ? null : zonedToInstant(time.date, time.time, time.tz));

/** Różnica w minutach (później = dodatnia); `null`, gdy któraś strona nie ma godziny. */
function minutesBetween(planned: Booking['start'], now: FlightTime | undefined): number | null {
  if (planned === undefined || now === undefined) return null;
  const a = instant(planned);
  return a === null ? null : Math.round((zonedToInstant(now.date, now.time, now.tz) - a) / MINUTE);
}

export type FlightEndDiff = {
  /** Względem rezerwacji: zmiana rozkładu (godzina z rozkładu inna niż w rezerwacji). */
  scheduleMin: number | null;
  /** Względem rezerwacji: godzina aktualna (szacowana albo rzeczywista, a bez niej rozkład). */
  nowMin: number | null;
  now: FlightTime | undefined;
};

export type FlightDiff = { departure: FlightEndDiff; arrival: FlightEndDiff; cancelled: boolean; diverted: boolean; changed: boolean };

/** Lot kontra rezerwacja: zmiana rozkładu, opóźnienie, odwołanie. `changed` = któraś różnica od `FLIGHT_CHANGE_MIN` minut. */
export function flightDiff(booking: Pick<Booking, 'start' | 'end'>, fact: FlightFact): FlightDiff {
  const end = (planned: Booking['start'], move: FlightFact['departure']): FlightEndDiff => {
    const now = move.revised ?? move.scheduled;
    return { scheduleMin: minutesBetween(planned, move.scheduled), nowMin: minutesBetween(planned, now), now };
  };
  const departure = end(booking.start, fact.departure);
  const arrival = end(booking.end, fact.arrival);
  const cancelled = fact.status === 'Canceled' || fact.status === 'CanceledUncertain';
  const diverted = fact.status === 'Diverted';
  const moved = [departure.nowMin, arrival.nowMin].some((each) => each !== null && Math.abs(each) >= FLIGHT_CHANGE_MIN);
  return { departure, arrival, cancelled, diverted, changed: cancelled || diverted || moved };
}

/**
 * Nowe godziny rezerwacji, gdy przewoźnik zmienił rozkład (godzina z rozkładu inna niż w rezerwacji). Samo opóźnienie
 * w dniu lotu zmienia plan, ale nie rezerwację. `null`, gdy rozkład się zgadza.
 */
export function scheduleChange(booking: Pick<Booking, 'ref' | 'start' | 'end'>, fact: FlightFact): BookingTimesUpdate | null {
  const diff = flightDiff(booking, fact);
  const start = diff.departure.scheduleMin !== null && Math.abs(diff.departure.scheduleMin) >= 1 ? fact.departure.scheduled : undefined;
  const end = diff.arrival.scheduleMin !== null && Math.abs(diff.arrival.scheduleMin) >= 1 ? fact.arrival.scheduled : undefined;
  if (start === undefined && end === undefined) return null;
  return { bookingRef: booking.ref, ...(start ? { start } : {}), ...(end ? { end } : {}) };
}

/** „+1 h 20 min”, „−15 min”, „bez zmian”. */
export function shiftText(minutes: number | null): string {
  if (minutes === null) return 'bez godziny w rezerwacji';
  if (Math.abs(minutes) < FLIGHT_CHANGE_MIN) return 'bez zmian';
  const abs = Math.abs(minutes);
  const parts = [abs >= 60 ? `${Math.floor(abs / 60)} h` : '', abs % 60 ? `${abs % 60} min` : ''].filter(Boolean).join(' ');
  return `${minutes > 0 ? '+' : '−'}${parts}`;
}

const timeText = (time: FlightTime | undefined) => (time === undefined ? '?' : `${shortDate(time.date)} ${time.time}`);

/** Jedna linia o locie dla AI i dla człowieka: „wylot: rezerwacja 7 gru 09:45, teraz 7 gru 10:30 (+45 min)”. */
export function flightDiffLines(booking: Pick<Booking, 'start' | 'end'>, fact: FlightFact): string[] {
  const diff = flightDiff(booking, fact);
  const line = (label: string, planned: Booking['start'], move: FlightFact['departure'], end: FlightEndDiff) => {
    const now = end.now;
    const kind = move.revised ? 'teraz' : 'w rozkładzie';
    const where = [move.airport, move.terminal ? `terminal ${move.terminal}` : '', move.gate ? `wyjście ${move.gate}` : ''].filter(Boolean).join(', ');
    return `${label}: rezerwacja ${planned?.time ? `${shortDate(planned.date)} ${planned.time}` : 'bez godziny'}, ${kind} ${timeText(now)} (${shiftText(end.nowMin)})${where ? ` — ${where}` : ''}`;
  };
  return [line('wylot', booking.start, fact.departure, diff.departure), line('przylot', booking.end, fact.arrival, diff.arrival)];
}

/** Zapis nowych godzin w rezerwacji (`BookingTimesUpdate`); strefa i dokładność z danych lotu. `null`, gdy nie ma rezerwacji. */
export function setBookingTimes(doc: Doc, update: BookingTimesUpdate): Doc | null {
  const booking = doc.bookings.find((each) => each.ref === update.bookingRef);
  if (booking === undefined) return null;
  const time = (value: FlightTime) => ({ date: value.date, time: value.time, precision: 'exact' as const, tz: value.tz });
  const next: Booking = { ...booking, ...(update.start ? { start: time(update.start) } : {}), ...(update.end ? { end: time(update.end) } : {}) };
  return { ...doc, bookings: doc.bookings.map((each) => (each.ref === booking.ref ? next : each)) };
}

/** „Rezerwacja „Lot …”: wylot 7 gru 10:30, przylot 7 gru 13:20 (nowy rozkład)”; przy innych rezerwacjach początek i koniec. */
export function bookingTimesText(doc: Doc, update: BookingTimesUpdate): string {
  const booking = doc.bookings.find((each) => each.ref === update.bookingRef);
  const flight = booking?.kind === 'flight';
  const parts = [update.start ? `${flight ? 'wylot' : 'początek'} ${timeText(update.start)}` : '', update.end ? `${flight ? 'przylot' : 'koniec'} ${timeText(update.end)}` : ''].filter(Boolean);
  return `Rezerwacja „${booking?.title ?? update.bookingRef}”: ${parts.join(', ')} (${flight ? 'nowy rozkład' : 'nowa godzina'})`;
}

/** Chwila (UTC) jako lokalna godzina strefy — do pokazania, kiedy AeroDataBox odświeżył dane. */
export const zonedLabel = (utc: string, tz: string): string | null => {
  const at = Date.parse(utc.replace(' ', 'T'));
  if (Number.isNaN(at)) return null;
  const local = instantToZoned(at, tz);
  return `${shortDate(local.date)} ${local.time}`;
};
