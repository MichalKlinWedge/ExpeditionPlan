import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { bookingCheckTargets, bookingTimesText, flightDiff, flightDiffLines, flightNumber, parseFlightStatus, scheduleChange, setBookingTimes, shiftText } from '../booking-check.ts';
import { TripDocument } from '../schemas/trip-document.ts';

const barcelona = TripDocument.parse(JSON.parse(readFileSync(fileURLToPath(new URL('../../../../fixtures/plans/barcelona/plan.json', import.meta.url)), 'utf8')));
const powrot = barcelona.bookings.find((booking) => booking.ref === 'lot-powrot')!;

/** Odpowiedź AeroDataBox w kształcie `FlightContract` (doc.aerodatabox.com, openapi v1). */
const adb = (dep: { scheduled: string; revised?: string }, arr: { scheduled: string; revised?: string }, extra: Record<string, unknown> = {}) => [
  {
    number: 'W6 1812',
    status: 'Delayed',
    codeshareStatus: 'IsOperator',
    isCargo: false,
    lastUpdatedUtc: '2026-12-07 08:10Z',
    departure: {
      airport: { iata: 'BCN', name: 'Barcelona El Prat', shortName: 'El Prat', timeZone: 'Europe/Madrid' },
      scheduledTime: { utc: 'x', local: dep.scheduled },
      ...(dep.revised ? { revisedTime: { utc: 'x', local: dep.revised } } : {}),
      terminal: '2',
      gate: 'B12',
      quality: ['Basic', 'Live'],
    },
    arrival: {
      airport: { iata: 'WRO', name: 'Wroclaw Copernicus', shortName: 'Wroclaw', timeZone: 'Europe/Warsaw' },
      scheduledTime: { utc: 'x', local: arr.scheduled },
      ...(arr.revised ? { revisedTime: { utc: 'x', local: arr.revised } } : {}),
      quality: ['Basic'],
    },
    ...extra,
  },
];

describe('numer lotu', () => {
  it('z pola numeru albo z tytułu, bez zgadywania z innych słów', () => {
    expect(flightNumber({ title: 'Lot', flight: { number: 'lo123' } })).toBe('LO 123');
    expect(flightNumber(powrot)).toBe('W6 1812');
    expect(flightNumber({ title: 'Przylot do Barcelony (T2)' })).toBeNull();
    expect(flightNumber({ title: 'Wylot Wrocław 15:40 → Kutaisi 21:10' })).toBeNull();
    expect(flightNumber({ title: 'Ryanair FR 2981 do Agadiru' })).toBe('FR 2981');
  });
});

describe('co sprawdzić', () => {
  it('lot z numerem, a bez numeru i bez strony — powód', () => {
    const targets = bookingCheckTargets(barcelona, '2026-12-01', () => true);
    expect(targets.flights).toEqual([{ bookingRef: 'lot-powrot', number: 'W6 1812', date: '2026-12-07', role: 'Departure' }]);
    expect(targets.skipped.map((each) => each.bookingRef)).toEqual(expect.arrayContaining(['lot-tam', 'mecz']));
    // Przylot bez wylotu w rezerwacji szuka się po dacie przylotu.
    const numbered = { ...barcelona, bookings: barcelona.bookings.map((booking) => (booking.ref === 'lot-tam' ? { ...booking, flight: { ...booking.flight, number: 'W6 1811' } } : booking)) };
    expect(bookingCheckTargets(numbered, '2026-12-01', () => true).flights[0]).toMatchObject({ bookingRef: 'lot-tam', date: '2026-12-05', role: 'Arrival' });
  });

  it('wydarzenie z linkiem, który wolno czytać; minione rezerwacje odpadają', () => {
    const doc = {
      ...barcelona,
      bookings: barcelona.bookings.map((booking) =>
        booking.ref === 'mecz'
          ? { ...booking, links: [{ label: 'Booking', url: 'https://www.booking.com/x' }, { label: 'Bilety', url: 'https://www.fcbarcelona.com/tickets.pdf' }, { label: 'Mecz', url: 'https://www.fcbarcelona.com/match' }] }
          : booking,
      ),
    };
    const targets = bookingCheckTargets(doc, '2026-12-01', (url) => !url.includes('booking.com'));
    expect(targets.pages).toEqual([{ bookingRef: 'mecz', url: 'https://www.fcbarcelona.com/match' }]);
    expect(bookingCheckTargets(doc, '2026-12-20', () => true)).toEqual({ flights: [], pages: [], skipped: [] });
  });
});

describe('stan lotu z AeroDataBox', () => {
  it('opóźnienie w dniu lotu: plan się zmienia, rezerwacja nie', () => {
    const fact = parseFlightStatus(adb({ scheduled: '2026-12-07 09:45+01:00', revised: '2026-12-07 10:30+01:00' }, { scheduled: '2026-12-07 12:35+01:00', revised: '2026-12-07 13:15+01:00' }), powrot, { number: 'W6 1812', date: '2026-12-07', role: 'Departure' })!;
    expect(fact).toMatchObject({ status: 'Delayed', live: true, departure: { airport: 'El Prat BCN', terminal: '2', gate: 'B12', revised: { date: '2026-12-07', time: '10:30', tz: 'Europe/Madrid' } } });
    const diff = flightDiff(powrot, fact);
    expect(diff).toMatchObject({ changed: true, cancelled: false, departure: { scheduleMin: 0, nowMin: 45 }, arrival: { scheduleMin: 0, nowMin: 40 } });
    expect(scheduleChange(powrot, fact)).toBeNull();
    expect(flightDiffLines(powrot, fact)[0]).toContain('teraz 7 gru 10:30 (+45 min)');
  });

  it('zmiana rozkładu trafia do rezerwacji, w strefach lotnisk', () => {
    const fact = parseFlightStatus(adb({ scheduled: '2026-12-07 08:55+01:00' }, { scheduled: '2026-12-07 11:45+01:00' }, { status: 'Expected' }), powrot, { number: 'W6 1812', date: '2026-12-07', role: 'Departure' })!;
    expect(fact.status).toBe('Expected');
    const update = scheduleChange(powrot, fact)!;
    expect(update).toEqual({ bookingRef: 'lot-powrot', start: { date: '2026-12-07', time: '08:55', tz: 'Europe/Madrid' }, end: { date: '2026-12-07', time: '11:45', tz: 'Europe/Warsaw' } });
    const doc = setBookingTimes(barcelona, update)!;
    expect(doc.bookings.find((booking) => booking.ref === 'lot-powrot')).toMatchObject({ start: { time: '08:55', tz: 'Europe/Madrid', precision: 'exact' }, end: { time: '11:45', tz: 'Europe/Warsaw' } });
    expect(TripDocument.safeParse(doc).success).toBe(true);
    expect(bookingTimesText(doc, update)).toBe('Rezerwacja „Wylot W6 1812 Barcelona T2 → Wrocław”: wylot 7 gru 08:55, przylot 7 gru 11:45 (nowy rozkład)');
  });

  it('odwołany, kod partnera i brak lotu', () => {
    const cancelled = parseFlightStatus(adb({ scheduled: '2026-12-07 09:45+01:00' }, { scheduled: '2026-12-07 12:35+01:00' }, { status: 'Canceled' }), powrot, { number: 'W6 1812', date: '2026-12-07', role: 'Departure' })!;
    expect(flightDiff(powrot, cancelled)).toMatchObject({ cancelled: true, changed: true });
    const codeshare = [
      ...adb({ scheduled: '2026-12-07 09:00+01:00' }, { scheduled: '2026-12-07 12:00+01:00' }, { codeshareStatus: 'IsCodeshared', number: 'XX 1' }),
      ...adb({ scheduled: '2026-12-07 09:45+01:00' }, { scheduled: '2026-12-07 12:35+01:00' }),
    ];
    expect(parseFlightStatus(codeshare, powrot, { number: 'W6 1812', date: '2026-12-07', role: 'Departure' })?.number).toBe('W6 1812');
    expect(parseFlightStatus([], powrot, { number: 'W6 1812', date: '2026-12-07', role: 'Departure' })).toBeNull();
  });

  it('przesunięcie słownie', () => {
    expect(shiftText(80)).toBe('+1 h 20 min');
    expect(shiftText(-15)).toBe('−15 min');
    expect(shiftText(3)).toBe('bez zmian');
    expect(shiftText(null)).toBe('bez godziny w rezerwacji');
  });
});
