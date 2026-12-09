import { describe, expect, it } from 'vitest';

import { canEditMemo, guessMemoKind, itemMemos, lodgingMemoTarget, maskedMemo, memoLine, memoMapsUrl, memoPhoneUrl, memoRow, memosFor, memosFromRows } from '../plan-memos.ts';

const refOf = new Map([
  ['id-item', 'item-1'],
  ['id-place', 'place-1'],
  ['id-booking', 'booking-1'],
]);
const ids = Object.fromEntries([...refOf].map(([id, ref]) => [ref, id]));

const row = (over: Record<string, unknown>) => ({ id: 'm1', trip_id: 't', item_id: null, place_id: null, booking_id: null, kind: 'text', label: null, value: 'x', created_by: 'u1', created_at: '2026-12-01T10:00:00Z', deleted_at: null, ...over });

describe('dopiski do planu', () => {
  it('wiersze na klucze planu: bez usuniętych i bez celu, w kolejności dopisania, niewysłane na końcu', () => {
    const memos = memosFromRows(
      [
        row({ id: 'm3', place_id: 'id-place', kind: 'code', label: 'PIN do drzwi', value: '4711', created_at: null, created_by: null }),
        row({ id: 'm2', item_id: 'id-item', created_at: '2026-12-02T10:00:00Z' }),
        row({ id: 'm1', item_id: 'id-item', value: 'pokój 12' }),
        row({ id: 'm4', item_id: 'id-item', deleted_at: '2026-12-03T00:00:00Z' }),
        row({ id: 'm5', item_id: 'id-gone' }),
        row({ id: 'm6', booking_id: 'id-booking', kind: 'dziwny' }),
      ],
      refOf,
    );
    expect(memos.map((memo) => memo.id)).toEqual(['m1', 'm6', 'm2', 'm3']);
    expect(memos[1]).toMatchObject({ target: { bookingRef: 'booking-1' }, kind: 'text' });
    expect(memos[3]).toMatchObject({ target: { placeRef: 'place-1' }, kind: 'code', label: 'PIN do drzwi', createdBy: null });
    expect(memosFor(memos, { itemRef: 'item-1' }).map((memo) => memo.id)).toEqual(['m1', 'm2']);
  });

  it('punkt pokazuje swoje dopiski i dopiski swojego miejsca', () => {
    const memos = memosFromRows([row({ id: 'a', item_id: 'id-item' }), row({ id: 'b', place_id: 'id-place' })], refOf);
    expect(itemMemos(memos, { ref: 'item-1', placeRef: 'place-1' }).map((memo) => [memo.id, memo.viaPlace ?? false])).toEqual([
      ['a', false],
      ['b', true],
    ]);
    expect(itemMemos(memos, { ref: 'item-1' }).map((memo) => memo.id)).toEqual(['a']);
  });

  it('nocleg: dopiski przy miejscu, bez miejsca przy rezerwacji', () => {
    expect(lodgingMemoTarget({ placeRef: 'p', booking: { ref: 'b', title: 'B' } })).toEqual({ placeRef: 'p' });
    expect(lodgingMemoTarget({ booking: { ref: 'b', title: 'B' } })).toEqual({ bookingRef: 'b' });
    expect(lodgingMemoTarget({})).toBeNull();
  });

  it('wiersz do zapisu: id celu z planu, pusta etykieta jako null, treść przycięta', () => {
    expect(memoRow('t', 'm', { placeRef: 'place-1' }, { label: ' ', value: ' 4711 ', kind: 'code' }, ids)).toEqual({
      id: 'm',
      trip_id: 't',
      item_id: null,
      place_id: 'id-place',
      booking_id: null,
      kind: 'code',
      label: null,
      value: '4711',
    });
    expect(() => memoRow('t', 'm', { itemRef: 'nie-ma' }, { label: '', value: 'x', kind: 'text' }, ids)).toThrow(/odśwież/);
    expect(() => memoRow('t', 'm', { itemRef: 'item-1' }, { label: '', value: '  ', kind: 'text' }, ids)).toThrow();
  });

  it('rodzaj z etykiety i treści', () => {
    expect(guessMemoKind('PIN do drzwi', '4711')).toBe('code');
    expect(guessMemoKind('Kod do skrzynki na klucze', '1234')).toBe('code');
    expect(guessMemoKind('Hasło Wi-Fi', 'abc')).toBe('code');
    expect(guessMemoKind('Adres dokładny', 'ul. Długa 5/3')).toBe('address');
    expect(guessMemoKind('Telefon do gospodarza', '+385 91 234 5678')).toBe('phone');
    expect(guessMemoKind('', '+48 600 100 200')).toBe('phone');
    expect(guessMemoKind('Numer pokoju', '12')).toBe('text');
    expect(guessMemoKind('Spinning', 'x')).toBe('text');
  });

  it('telefon, mapy, ukrycie kodu i linia w planie', () => {
    expect(memoPhoneUrl('+385 (91) 234-5678')).toBe('tel:+385912345678');
    expect(memoPhoneUrl('pokój 12')).toBeNull();
    expect(memoMapsUrl('ul. Długa 5/3,\n Split')).toBe('https://www.google.com/maps/search/?api=1&query=ul.%20D%C5%82uga%205%2F3%2C%20Split');
    expect(maskedMemo('12')).toBe('••••');
    expect(maskedMemo('1234567890')).toBe('••••••••');
    expect(memoLine({ label: 'PIN do drzwi', kind: 'code', value: '4711' })).toBe('PIN do drzwi: ••••');
    expect(memoLine({ label: '', kind: 'address', value: 'ul. Długa 5' })).toBe('Adres: ul. Długa 5');
    expect(memoLine({ label: '', kind: 'text', value: 'a'.repeat(80) }, 10)).toBe(`${'a'.repeat(9)}…`);
  });

  it('kto zmienia: autor, organizator i edytor; niewysłany wpis z telefonu', () => {
    expect(canEditMemo({ createdBy: 'u1' }, 'u1', false)).toBe(true);
    expect(canEditMemo({ createdBy: 'u1' }, 'u2', false)).toBe(false);
    expect(canEditMemo({ createdBy: 'u1' }, 'u2', true)).toBe(true);
    expect(canEditMemo({ createdBy: null }, 'u2', false)).toBe(true);
  });
});
