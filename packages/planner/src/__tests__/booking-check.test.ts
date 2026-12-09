import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { type FlightFact, type FlightLookup, StoredBookingCheck, TripDocument } from '@expeditionplan/core';
import { describe, expect, it } from 'vitest';

import {
  AERODATABOX_RAPIDAPI,
  applyBookingSuggestion,
  bookingCheckPrompt,
  bookingSuggestionLocked,
  fetchFlightStatus,
  finishBookingCheck,
  lookupFlights,
  pendingBookingSuggestions,
} from '../booking-check.ts';

const barcelona = TripDocument.parse(JSON.parse(readFileSync(fileURLToPath(new URL('../../../../fixtures/plans/barcelona/plan.json', import.meta.url)), 'utf8')));
const target = { bookingRef: 'lot-powrot', number: 'W6 1812', date: '2026-12-07', role: 'Departure' as const };

const fact = (dep: string, arr: string, revisedDep?: string, status = 'Expected'): FlightFact => ({
  number: 'W6 1812',
  status,
  live: revisedDep !== undefined,
  departure: { airport: 'El Prat BCN', scheduled: { date: '2026-12-07', time: dep, tz: 'Europe/Madrid' }, ...(revisedDep ? { revised: { date: '2026-12-07', time: revisedDep, tz: 'Europe/Madrid' } } : {}) },
  arrival: { airport: 'Wroclaw WRO', scheduled: { date: '2026-12-07', time: arr, tz: 'Europe/Warsaw' } },
});

describe('AeroDataBox — zapytanie', () => {
  it('RapidAPI: nagłówki klucza i hosta, numer bez spacji, 204 = brak lotu', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    expect(await fetchFlightStatus(target, { key: 'k' }, fake)).toBeNull();
    expect(calls[0]!.url).toBe(`${AERODATABOX_RAPIDAPI}flights/number/W61812/2026-12-07?dateLocalRole=Departure&withAircraftImage=false&withLocation=false`);
    expect(calls[0]!.headers).toMatchObject({ 'X-RapidAPI-Key': 'k', 'X-RapidAPI-Host': 'aerodatabox.p.rapidapi.com' });
    await fetchFlightStatus(target, { key: 'k', url: 'https://api.aerodatabox.com/' }, fake);
    expect(calls[1]!.headers).toMatchObject({ 'X-Api-Key': 'k' });
  });

  it('odrzucony klucz przerywa resztę lotów bez kolejnych zapytań', async () => {
    let count = 0;
    const fake = (async () => {
      count++;
      return new Response('{}', { status: 401 });
    }) as unknown as typeof fetch;
    const results = await lookupFlights(barcelona, [target, { ...target, bookingRef: 'lot-tam', role: 'Arrival', date: '2026-12-05' }], { key: 'k' }, { fetch: fake, sleep: async () => {} });
    expect(count).toBe(1);
    expect(results.map((each) => each.problem)).toEqual(['AeroDataBox odrzucił klucz (AERODATABOX_API_KEY).', 'AeroDataBox odrzucił klucz (AERODATABOX_API_KEY).']);
  });
});

describe('sprawdzenie rezerwacji — wynik', () => {
  const delayed: FlightLookup = { ...target, fact: fact('09:45', '12:35', '11:05', 'Delayed') };
  const rescheduled: FlightLookup = { ...target, fact: fact('08:55', '11:45') };

  it('prompt ma porównanie lotu z rezerwacją i punkty rezerwacji', () => {
    const prompt = bookingCheckPrompt(barcelona, new Set(['d3-wylot']), { flights: [delayed], pages: [], pasted: '', today: '2026-12-07' });
    expect(prompt).toContain('teraz 7 gru 11:05 (+1 h 20 min)');
    expect(prompt).toContain('"editedByHand": true');
    expect(prompt).toContain('"suggestions"');
  });

  it('stan lotu z kodu, zmiana rozkładu dopięta do propozycji tej rezerwacji, zmyślone klucze odpadają', () => {
    const stored = finishBookingCheck(
      barcelona,
      {
        summary: 'Lot powrotny wcześniej.',
        bookings: [{ bookingRef: 'lot-powrot', state: 'ok', detail: 'AI się pomyliło' }, { bookingRef: 'nie-ma', state: 'changed', detail: 'x' }],
        suggestions: [{ bookingRef: 'lot-powrot', title: 'Wcześniejszy wylot', why: 'rozkład', ops: [{ op: 'set_field', itemRef: 'd3-wylot', field: 'start', value: '08:55' }] }],
      },
      { flights: [rescheduled], pages: [], skipped: [{ bookingRef: 'lot-tam', reason: 'brak numeru' }], pasted: '' },
    );
    expect(StoredBookingCheck.safeParse(stored).success).toBe(true);
    expect(stored.check.bookings).toEqual([{ bookingRef: 'lot-powrot', state: 'changed', detail: 'AI się pomyliło' }]);
    expect(stored.check.suggestions).toHaveLength(1);
    expect(stored.check.suggestions[0]).toMatchObject({ id: 'b1', bookingTimes: { start: { time: '08:55' }, end: { time: '11:45' } } });
    expect(pendingBookingSuggestions({ ...stored, dismissed: ['b1'] })).toEqual([]);
  });

  it('bez propozycji AI zmiana rozkładu jest osobną propozycją; samo opóźnienie jej nie daje', () => {
    const only = finishBookingCheck(barcelona, { summary: 's', bookings: [], suggestions: [] }, { flights: [rescheduled], pages: [], skipped: [], pasted: '' });
    expect(only.check.suggestions).toMatchObject([{ id: 'b1', title: 'W6 1812: nowy rozkład w rezerwacji', ops: [] }]);
    const late = finishBookingCheck(barcelona, { summary: 's', bookings: [], suggestions: [] }, { flights: [delayed], pages: [], skipped: [], pasted: '' });
    expect(late.check.suggestions).toEqual([]);
    expect(late.check.bookings[0]).toMatchObject({ state: 'changed' });
  });

  it('godziny rezerwacji od AI tylko przy fakcie spoza AeroDataBox; oceny rezerwacji bez faktu odpadają', () => {
    const stored = finishBookingCheck(
      barcelona,
      {
        summary: 's',
        bookings: [
          { bookingRef: 'mecz', state: 'changed', detail: 'mecz o 21:00' },
          { bookingRef: 'lot-tam', state: 'ok', detail: 'bez faktu' },
        ],
        suggestions: [
          { bookingRef: 'mecz', title: 'Mecz później', why: 'wiadomość', ops: [{ op: 'set_field', itemRef: 'd2-mecz', field: 'start', value: '21:00' }], newBookingTimes: { start: { date: '2026-12-06', time: '21:00' } } },
          { bookingRef: 'lot-powrot', title: 'Lot', why: 'w', ops: [{ op: 'set_field', itemRef: 'd3-wylot', field: 'start', value: '11:05' }], newBookingTimes: { start: { date: '2026-12-07', time: '11:05' } } },
        ],
      },
      { flights: [delayed], pages: [], skipped: [], pasted: 'Mecz przełożony na 21:00' },
    );
    expect(stored.check.bookings.map((each) => each.bookingRef)).toEqual(['mecz', 'lot-powrot']);
    expect(stored.check.suggestions[0]!.bookingTimes).toEqual({ bookingRef: 'mecz', start: { date: '2026-12-06', time: '21:00', tz: 'Europe/Madrid' } });
    expect(stored.check.suggestions[1]!.bookingTimes).toBeUndefined();
    expect(StoredBookingCheck.safeParse(stored).success).toBe(true);
  });

  it('zastosowanie: rezerwacja, godzina punktu zmienionego ręcznie (strefa zostaje), inne punkty ręczne nietknięte', () => {
    const suggestion = {
      id: 'b1',
      bookingRef: 'lot-powrot',
      title: 't',
      why: 'w',
      bookingTimes: { bookingRef: 'lot-powrot', start: { date: '2026-12-07', time: '08:55', tz: 'Europe/Madrid' } },
      ops: [
        { op: 'set_field' as const, itemRef: 'd3-przylot-wroclaw', field: 'start' as const, value: '11:45' },
        { op: 'remove_item' as const, itemRef: 'd2-mecz', toPool: true },
      ],
    };
    const locked = new Set(['d3-przylot-wroclaw', 'd2-mecz']);
    expect([...bookingSuggestionLocked(barcelona, locked, suggestion)]).toEqual(['d2-mecz']);
    const result = applyBookingSuggestion(barcelona, locked, suggestion, () => 'n');
    expect(result.results.map((each) => each.ok)).toEqual([true, true, false]);
    expect(result.doc.bookings.find((each) => each.ref === 'lot-powrot')?.start?.time).toBe('08:55');
    expect(result.doc.items.find((each) => each.ref === 'd3-przylot-wroclaw')?.time).toEqual({ precision: 'exact', start: '11:45', tz: 'Europe/Warsaw' });
  });
});
