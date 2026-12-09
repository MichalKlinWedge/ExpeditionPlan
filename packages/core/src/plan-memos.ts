import { z } from 'zod';

import type { DayLodging } from './plan-info.ts';

/**
 * Dopiski do planu (tabela `plan_memos`, poza dokumentem planu — jak `packing_carriers`): to, co
 * uczestnicy dopisują sobie w terenie przy punkcie dnia albo przy noclegu — PIN do drzwi, kod do
 * skrzynki na klucze, dokładny adres, numer pokoju, telefon do gospodarza. Każdy wpis to osobny
 * wiersz (etykieta + wartość + rodzaj), więc dwie osoby piszące offline nie nadpisują sobie wpisów,
 * a przeliczenie planu, szkic AI ani „Przelicz przejazdy” ich nie ruszają: wskazują id punktu,
 * miejsca albo rezerwacji, a te zostają przy edycji. Dopiski nie idą do AI ani pod link publiczny.
 */

export const MEMO_KINDS = ['text', 'code', 'address', 'phone'] as const;
export type MemoKind = (typeof MEMO_KINDS)[number];

export const MEMO_KIND: Record<MemoKind, string> = { text: 'tekst', code: 'kod / PIN (ukryty)', address: 'adres', phone: 'telefon' };

export const MEMO_LABEL_MAX = 60;
export const MEMO_VALUE_MAX = 2000;

/** Wpis z formularza (web i telefon). */
export const MemoInput = z.object({
  label: z.string().trim().max(MEMO_LABEL_MAX, { message: `Etykieta najwyżej ${MEMO_LABEL_MAX} znaków.` }),
  value: z.string().trim().min(1, { message: 'Wpisz treść dopisku.' }).max(MEMO_VALUE_MAX, { message: `Dopisek najwyżej ${MEMO_VALUE_MAX} znaków.` }),
  kind: z.enum(MEMO_KINDS),
});
export type MemoInput = z.infer<typeof MemoInput>;

/** Do czego jest dopisek: punkt planu, miejsce (nocleg, wszystkie punkty w tym miejscu) albo rezerwacja noclegu. */
export type MemoTarget = { itemRef: string } | { placeRef: string } | { bookingRef: string };

export type PlanMemo = {
  id: string;
  target: MemoTarget;
  kind: MemoKind;
  label: string;
  value: string;
  /** Autor; `null` = wpis z tego telefonu jeszcze niewysłany. */
  createdBy: string | null;
  createdAt: string;
};

/** Gotowe etykiety w formularzu: dotknięcie ustawia etykietę i rodzaj. */
export const MEMO_SUGGESTIONS: readonly { label: string; kind: MemoKind }[] = [
  { label: 'PIN do drzwi', kind: 'code' },
  { label: 'Kod do skrzynki na klucze', kind: 'code' },
  { label: 'Wi-Fi', kind: 'code' },
  { label: 'Adres dokładny', kind: 'address' },
  { label: 'Numer pokoju', kind: 'text' },
  { label: 'Telefon do gospodarza', kind: 'phone' },
  { label: 'Dojazd i parking', kind: 'text' },
];

const targetColumn = { itemRef: 'item_id', placeRef: 'place_id', bookingRef: 'booking_id' } as const;
type TargetKey = keyof typeof targetColumn;

const targetEntry = (target: MemoTarget): [TargetKey, string] => {
  if ('itemRef' in target) return ['itemRef', target.itemRef];
  if ('placeRef' in target) return ['placeRef', target.placeRef];
  return ['bookingRef', target.bookingRef];
};

export const sameMemoTarget = (a: MemoTarget, b: MemoTarget): boolean => {
  const [ka, ra] = targetEntry(a);
  const [kb, rb] = targetEntry(b);
  return ka === kb && ra === rb;
};

/** Wiersze `plan_memos` (z `pull_changes` albo z bazy telefonu) → dopiski na klucze planu; usunięte i bez celu pomija, kolejność dopisania. */
export function memosFromRows(rows: readonly Record<string, unknown>[], refOf: ReadonlyMap<string, string>): PlanMemo[] {
  const memos: PlanMemo[] = [];
  for (const row of rows) {
    if (row.deleted_at !== null && row.deleted_at !== undefined) continue;
    const target = (Object.entries(targetColumn) as [TargetKey, string][])
      .map(([key, column]) => {
        const id = row[column];
        const ref = typeof id === 'string' ? refOf.get(id) : undefined;
        return ref === undefined ? null : ({ [key]: ref } as MemoTarget);
      })
      .find((each) => each !== null);
    if (target === undefined || typeof row.id !== 'string' || typeof row.value !== 'string') continue;
    const kind = MEMO_KINDS.includes(row.kind as MemoKind) ? (row.kind as MemoKind) : 'text';
    memos.push({
      id: row.id,
      target,
      kind,
      label: typeof row.label === 'string' ? row.label : '',
      value: row.value,
      createdBy: typeof row.created_by === 'string' ? row.created_by : null,
      createdAt: typeof row.created_at === 'string' ? row.created_at : '',
    });
  }
  // Wpis bez daty (z telefonu, niewysłany) na koniec; id to UUIDv7, więc rośnie z czasem.
  const key = (memo: PlanMemo) => `${memo.createdAt === '' ? '~' : memo.createdAt}|${memo.id}`;
  return memos.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

export const memosFor = (memos: readonly PlanMemo[], target: MemoTarget): PlanMemo[] => memos.filter((memo) => sameMemoTarget(memo.target, target));

/** Dopiski przy punkcie: jego własne, potem te przy jego miejscu (`viaPlace`, np. PIN noclegu przy „Zameldowaniu”). */
export function itemMemos(memos: readonly PlanMemo[], item: { ref: string; placeRef?: string | undefined }): (PlanMemo & { viaPlace?: true })[] {
  const own = memosFor(memos, { itemRef: item.ref });
  const place = item.placeRef === undefined ? [] : memosFor(memos, { placeRef: item.placeRef }).map((memo) => ({ ...memo, viaPlace: true as const }));
  return [...own, ...place];
}

/**
 * Dopiski noclegu dnia trzymają się miejsca noclegu (zostają, gdy rezerwacja się zmieni, i widać je
 * każdej nocy w tym miejscu), a bez miejsca — rezerwacji.
 */
export function lodgingMemoTarget(lodging: Pick<DayLodging, 'placeRef' | 'booking'>): MemoTarget | null {
  if (lodging.placeRef !== undefined) return { placeRef: lodging.placeRef };
  if (lodging.booking !== undefined) return { bookingRef: lodging.booking.ref };
  return null;
}

/** Wiersz do zapisu (outbox telefonu albo web). `ids` = klucz planu → id wiersza. */
export type MemoRow = { id: string; trip_id: string; item_id: string | null; place_id: string | null; booking_id: string | null; kind: MemoKind; label: string | null; value: string };

export function memoRow(tripId: string, id: string, target: MemoTarget, input: MemoInput, ids: Readonly<Record<string, string>>): MemoRow {
  const [key, ref] = targetEntry(target);
  const targetId = ids[ref];
  if (targetId === undefined) throw new Error(`Brak „${ref}” w planie — odśwież plan`);
  const parsed = MemoInput.parse(input);
  return {
    id,
    trip_id: tripId,
    item_id: key === 'itemRef' ? targetId : null,
    place_id: key === 'placeRef' ? targetId : null,
    booking_id: key === 'bookingRef' ? targetId : null,
    kind: parsed.kind,
    label: parsed.label === '' ? null : parsed.label,
    value: parsed.value,
  };
}

/** Zmienić albo usunąć dopisek może autor, organizator i edytor; niewysłany wpis z telefonu jest mój. */
export const canEditMemo = (memo: Pick<PlanMemo, 'createdBy'>, userId: string | null, mayEditAll: boolean): boolean =>
  mayEditAll || memo.createdBy === null || (userId !== null && memo.createdBy === userId);

const PHONE = /^\+?[\d\s().-]{6,}$/;
const digits = (value: string) => value.replace(/\D/g, '');

const looksLikePhone = (value: string) => PHONE.test(value.trim()) && digits(value).length >= 7 && digits(value).length <= 15;

/** Rodzaj podpowiadany z etykiety i treści, póki użytkownik nie wybierze sam. */
export function guessMemoKind(label: string, value: string): MemoKind {
  const name = label.toLowerCase();
  if (/(^|[^a-ząćęłńóśźż])(pin|kod|hasł|hasl|wi-?fi|sejf|domofon|skrytk|klucz)/.test(name)) return 'code';
  if (/adres/.test(name)) return 'address';
  if (looksLikePhone(value) && (name === '' || /tel|telefon|gospodar|właściciel|kontakt|recepcj|komórk|numer do/.test(name))) return 'phone';
  return 'text';
}

/** Link `tel:` z numeru dopisku; `null`, gdy to nie wygląda na numer. */
export function memoPhoneUrl(value: string): string | null {
  if (!looksLikePhone(value)) return null;
  return `tel:${value.trim().startsWith('+') ? '+' : ''}${digits(value)}`;
}

/** Adres z dopisku w mapach (Google Maps URLs: zwykły link wyszukiwania, nic nie pobieramy ani nie zapisujemy). */
export const memoMapsUrl = (value: string): string => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(value.trim().replace(/\s+/g, ' '))}`;

/** Ukryta wartość kodu, póki ktoś jej nie odsłoni. */
export const maskedMemo = (value: string): string => '•'.repeat(Math.min(Math.max(value.trim().length, 4), 8));

/** Etykieta dopisku do pokazania; bez własnej — nazwa rodzaju (poza zwykłym tekstem). */
export const memoTitle = (memo: Pick<PlanMemo, 'label' | 'kind'>): string => memo.label || (memo.kind === 'code' ? 'Kod' : memo.kind === 'address' ? 'Adres' : memo.kind === 'phone' ? 'Telefon' : '');

/** Krótka linia w wierszu planu: kody ukryte, długie teksty ucięte. */
export function memoLine(memo: Pick<PlanMemo, 'label' | 'kind' | 'value'>, max = 60): string {
  const value = memo.kind === 'code' ? maskedMemo(memo.value) : memo.value.replace(/\s+/g, ' ').trim();
  const short = value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
  const title = memoTitle(memo);
  return title === '' ? short : `${title}: ${short}`;
}
