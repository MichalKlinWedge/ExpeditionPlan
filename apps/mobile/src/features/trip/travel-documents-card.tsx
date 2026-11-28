import { ID_DOCUMENT, ID_DOCUMENT_VALID, ID_NUMBER_FIELD, ID_NUMBER_MAX, type IdDocument, idDocumentProblem, localToday, normalizeIdNumber } from '@expeditionplan/core';
import { type CachedTrip, setTravelerDocuments, setTravelerIdNumbers } from '@expeditionplan/sync';
import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { Button } from '@/components/button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { localDb } from '@/lib/local-db';

/**
 * Ważność i numery paszportu, dowodu i EKUZ uczestników — offline, z planu zapisanego w telefonie (te same
 * ostrzeżenia co „Gotowość do wyjazdu” na webie, `core/travel-documents.ts`). Numery są w wierszach
 * `traveler_id_numbers`, które telefon dostaje tylko wtedy, gdy RLS pozwala je zobaczyć (organizator,
 * edytor, sama osoba i jej opiekun). „zmień” zapisuje przez outbox (`setTravelerDocuments`,
 * `setTravelerIdNumbers`, także offline): organizator i edytor każdemu, uczestnik połączony z kontem
 * sobie i swoim dzieciom. Karty nie ma, gdy nie ma żadnej daty ani numeru ani osoby, której dane wolno mi zmienić.
 */

const RED = '#D92D20';
const AMBER = '#b26a00';
const DOCS: IdDocument[] = ['passport', 'id_card', 'ekuz'];
const FIELD: Record<IdDocument, 'passport_until' | 'id_card_until' | 'ekuz_until'> = { passport: 'passport_until', id_card: 'id_card_until', ekuz: 'ekuz_until' };
const LABEL: Record<IdDocument, string> = { passport: 'Paszport ważny do', id_card: 'Dowód ważny do', ekuz: 'EKUZ ważna do' };
const NUMBER_LABEL: Record<IdDocument, string> = { passport: 'Nr paszportu', id_card: 'Nr dowodu', ekuz: 'Nr karty EKUZ' };
type Numbers = { id: string } & Partial<Record<(typeof ID_NUMBER_FIELD)[IdDocument], string | null>>;
const EMPTY: Record<IdDocument, string> = { passport: '', id_card: '', ekuz: '' };

const dayMonthYear = (date: string) => `${Number(date.slice(8))}.${date.slice(5, 7)}.${date.slice(0, 4)}`;

/** Prawdziwa data kalendarzowa RRRR-MM-DD (nie 2027-02-31). */
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

type Row = { id: string; ref?: string | null; name?: string; user_id?: string | null; guardian_id?: string | null; to_date?: string | null } & Partial<Record<(typeof FIELD)[IdDocument], string | null>>;

export function TravelDocumentsCard({
  trip,
  tripId,
  userId,
  canEditAll,
  onChanged,
}: {
  trip: CachedTrip;
  tripId?: string;
  /** Zalogowany użytkownik; `null` = tylko odczyt. */
  userId: string | null;
  canEditAll: boolean;
  onChanged?: () => void;
}) {
  const theme = useTheme();
  const [editing, setEditing] = useState<string | null>(null);
  const [values, setValues] = useState<Record<IdDocument, string>>(EMPTY);
  const [numbers, setNumbers] = useState<Record<IdDocument, string>>(EMPTY);
  const [message, setMessage] = useState('');
  const today = localToday();
  const doc = trip.state.doc;
  const order = new Map(doc.travelers.map((each, index) => [each.ref, index]));
  const rows = [...(trip.live.travelers as Row[])].sort((a, b) => (order.get(a.ref ?? '') ?? 1e6) - (order.get(b.ref ?? '') ?? 1e6));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const numbersOf = new Map((trip.live.idNumbers as Numbers[]).map((row) => [row.id, row]));
  const numberOf = (row: Row, document: IdDocument) => numbersOf.get(row.id)?.[ID_NUMBER_FIELD[document]] ?? null;
  const mayEdit = (row: Row) =>
    tripId !== undefined && userId !== null && onChanged !== undefined && (canEditAll || row.user_id === userId || (row.guardian_id != null && byId.get(row.guardian_id)?.user_id === userId));
  const people = rows
    .map((row) => ({ row, docs: DOCS.filter((document) => typeof row[FIELD[document]] === 'string' || numberOf(row, document) !== null).map((document) => [document, row[FIELD[document]] ?? null, numberOf(row, document)] as const) }))
    .filter((each) => each.docs.length > 0 || mayEdit(each.row));
  if (people.length === 0) return null;

  const start = (row: Row) => {
    setEditing(row.id);
    setValues({ passport: row.passport_until ?? '', id_card: row.id_card_until ?? '', ekuz: row.ekuz_until ?? '' });
    setNumbers({ passport: numberOf(row, 'passport') ?? '', id_card: numberOf(row, 'id_card') ?? '', ekuz: numberOf(row, 'ekuz') ?? '' });
    setMessage('');
  };
  const save = (row: Row) => {
    const typed = Object.fromEntries(DOCS.map((document) => [document, values[document].trim()])) as Record<IdDocument, string>;
    if (DOCS.some((document) => typed[document] !== '' && !isDate(typed[document]))) {
      setMessage('Data w formacie RRRR-MM-DD albo puste pole.');
      return;
    }
    const clean = {} as Record<IdDocument, string | null>;
    for (const document of DOCS) {
      const value = normalizeIdNumber(numbers[document]);
      if (value !== null && typeof value !== 'string') {
        setMessage(value.error);
        return;
      }
      clean[document] = value;
    }
    try {
      const date = (document: IdDocument) => (typed[document] === '' ? null : typed[document]);
      setTravelerDocuments(localDb, tripId!, row.id, { passportUntil: date('passport'), idCardUntil: date('id_card'), ekuzUntil: date('ekuz') });
      // Bez numerów i bez dawnego wiersza nie ma czego zapisywać.
      if (numbersOf.has(row.id) || DOCS.some((document) => clean[document] !== null)) {
        setTravelerIdNumbers(localDb, tripId!, row.id, { passportNo: clean.passport, idCardNo: clean.id_card, ekuzNo: clean.ekuz });
      }
      setEditing(null);
      onChanged?.();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Dokumenty podróży</ThemedText>
      {people.map(({ row, docs }) => {
        const back = row.to_date ?? doc.trip.endDate;
        const name = row.name ?? doc.travelers.find((each) => each.ref === row.ref)?.name ?? '?';
        return (
          <View key={row.id} style={styles.block}>
            <View style={styles.row}>
              <ThemedText type="small" style={styles.grow}>
                {name}
              </ThemedText>
              {mayEdit(row) && editing !== row.id && <Button small label="zmień" onPress={() => start(row)} />}
            </View>
            {editing === row.id ? (
              <View style={styles.block}>
                {DOCS.map((document) => (
                  <View key={document} style={styles.row}>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.label}>
                      {LABEL[document]}
                    </ThemedText>
                    <TextInput
                      value={values[document]}
                      onChangeText={(text) => setValues({ ...values, [document]: text })}
                      keyboardType="numbers-and-punctuation"
                      maxLength={10}
                      placeholder="RRRR-MM-DD"
                      placeholderTextColor={theme.textSecondary}
                      style={[styles.input, styles.grow, { color: theme.text, borderColor: theme.backgroundSelected }]}
                    />
                  </View>
                ))}
                {DOCS.map((document) => (
                  <View key={`no-${document}`} style={styles.row}>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.label}>
                      {NUMBER_LABEL[document]}
                    </ThemedText>
                    <TextInput
                      value={numbers[document]}
                      onChangeText={(text) => setNumbers({ ...numbers, [document]: text })}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      maxLength={ID_NUMBER_MAX}
                      style={[styles.input, styles.grow, { color: theme.text, borderColor: theme.backgroundSelected }]}
                    />
                  </View>
                ))}
                <ThemedText type="small" themeColor="textSecondary">
                  Puste pole = brak daty albo numeru. Numery widzi tylko organizator, edytor i sama osoba. U osoby z kontem dane uzupełnią się też w jej innych wyjazdach, gdzie pole jest puste.
                </ThemedText>
                {message !== '' && (
                  <ThemedText type="small" style={{ color: RED }}>
                    {message}
                  </ThemedText>
                )}
                <View style={styles.row}>
                  <Button small variant="primary" label="Zapisz" onPress={() => save(row)} />
                  <Button small label="Anuluj" onPress={() => setEditing(null)} />
                </View>
              </View>
            ) : docs.length === 0 ? (
              <ThemedText type="small" themeColor="textSecondary">
                brak danych
              </ThemedText>
            ) : (
              docs.map(([document, until, number]) => {
                const found = until === null ? null : idDocumentProblem(document, until, back, today);
                const no = number === null ? '' : ` nr ${number}`;
                return (
                  <ThemedText
                    key={document}
                    type="small"
                    themeColor={found === null ? 'textSecondary' : undefined}
                    style={found === null ? undefined : { color: found.problem === 'short_margin' ? AMBER : RED }}>
                    {found !== null
                      ? `⚠ ${found.text}${number === null ? '' : ` (nr ${number})`}`
                      : until === null
                        ? `${ID_DOCUMENT[document]}${no}`
                        : `${ID_DOCUMENT[document]}${no} ${ID_DOCUMENT_VALID[document]} do ${dayMonthYear(until)}`}
                  </ThemedText>
                );
              })
            )}
          </View>
        );
      })}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, padding: Spacing.three, gap: Spacing.two },
  block: { gap: Spacing.one },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  grow: { flex: 1 },
  label: { width: 130 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: Spacing.two, paddingVertical: Spacing.one, fontSize: 15 },
});
