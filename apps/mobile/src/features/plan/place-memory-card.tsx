import { memoriesOf, memorySummary, PLACE_VERDICT, type PlaceVerdict, verdictLabel, visitedInTrip, type PlanItem } from '@expeditionplan/core';
import type { CachedTrip } from '@expeditionplan/sync';
import { useEffect, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { Button } from '@/components/button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { cachedMemories, failedMemories, fetchPlaceMemories, memoriesWithPending, onPlaceMemories, pendingMemories, savePlaceMemory } from '@/features/trip/place-memory';
import { useTheme } from '@/hooks/use-theme';

const ICON: Record<PlaceVerdict, string> = { worth: '👍', not_worth: '👎' };

/**
 * Ocena miejsca punktu w jego szczegółach — jak na webie („Miejsca”, „Wszystkie miejsca”): moje „warto / nie
 * warto” (drugie dotknięcie cofa) i notatka na przyszłość, pod nimi wpisy innych. Działa offline: zapis
 * czeka w kolejce (`features/trip/place-memory.ts`). Ocena po wizycie (`visitedInTrip`: minął punkt planu
 * w tym miejscu), notatka zawsze. Miejsce przejazdu = jego cel, jak przy przewodniku.
 */
export function PlaceMemoryCard({ trip, item, userId }: { trip: CachedTrip; item: PlanItem; userId: string }) {
  const theme = useTheme();
  const [, setVersion] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  // Chwila otwarcia szczegółów — wystarczy do sprawdzenia, czy punkt w tym miejscu już minął.
  const [now] = useState(() => Date.now());
  useEffect(() => {
    const stop = onPlaceMemories(() => setVersion((each) => each + 1));
    void fetchPlaceMemories().catch(() => undefined);
    return stop;
  }, []);

  const placeRef = item.leg?.toPlaceRef ?? item.placeRef;
  const place = placeRef === undefined ? undefined : trip.state.doc.places.find((each) => each.ref === placeRef);
  const placeId = placeRef === undefined ? undefined : trip.ids[placeRef];
  if (place === undefined || placeId === undefined || place.name.trim() === '') return null;

  const at = place.lat === undefined || place.lng === undefined ? undefined : ([place.lng, place.lat] as [number, number]);
  const pending = pendingMemories();
  const waiting = pending.some((each) => each.placeId === placeId);
  const summary = memorySummary(memoriesOf({ name: place.name, at }, memoriesWithPending(cachedMemories(), pending, userId)), userId);
  const mine = summary.mine;
  const failed = failedMemories()[placeId];
  const canRate = visitedInTrip(trip.state.doc, place.ref, now);
  const others = summary.entries.filter((entry) => !entry.mine);
  const total = verdictLabel(summary);
  const author = (trip.live.travelers as { name?: string; user_id?: string | null }[]).find((row) => row.user_id === userId)?.name ?? 'Ja';
  const save = (verdict: PlaceVerdict | null, note: string) =>
    savePlaceMemory({ placeId, userId, author, name: place.name, lat: place.lat ?? null, lng: place.lng ?? null, verdict, note: note.trim() });

  return (
    <View style={styles.group}>
      <ThemedText type="smallBold">
        Ocena miejsca{place.name !== item.title ? `: ${place.name}` : ''}
        {total ? (
          <ThemedText type="small" themeColor="textSecondary">
            {'  '}
            {total}
          </ThemedText>
        ) : null}
      </ThemedText>
      <View style={styles.row}>
        {/* Wybrana ocena podświetlona; ponowne dotknięcie ją cofa. */}
        {(['worth', 'not_worth'] as const).map((verdict) => {
          const active = mine?.verdict === verdict;
          if (!canRate && !active) return null;
          return (
            <Button
              key={verdict}
              small
              variant={active ? 'primary' : 'secondary'}
              label={`${ICON[verdict]} ${PLACE_VERDICT[verdict]}`}
              onPress={() => save(active ? null : verdict, mine?.note ?? '')}
            />
          );
        })}
        {editing === null && <Button small label={mine?.note ? 'Zmień notatkę' : 'Notatka na przyszłość'} onPress={() => setEditing(mine?.note ?? '')} />}
      </View>
      {!canRate && (
        <ThemedText type="small" themeColor="textSecondary">
          Ocenisz po wizycie: gdy minie data i godzina punktu planu w tym miejscu. Notatkę możesz dodać już teraz.
        </ThemedText>
      )}
      {editing !== null ? (
        <View style={styles.edit}>
          <TextInput
            value={editing}
            onChangeText={setEditing}
            maxLength={1000}
            multiline
            autoFocus
            placeholder="Np. „rano tłumy, wejść przed 8:00”"
            placeholderTextColor={theme.textSecondary}
            style={[styles.input, { color: theme.text, borderColor: theme.backgroundSelected }]}
          />
          <View style={styles.row}>
            <Button
              small
              variant="primary"
              label="Zapisz"
              onPress={() => {
                save(mine?.verdict ?? null, editing);
                setEditing(null);
              }}
            />
            <Button small label="Anuluj" onPress={() => setEditing(null)} />
          </View>
        </View>
      ) : (
        mine?.note && (
          <ThemedText type="small">
            <ThemedText type="small" themeColor="textSecondary">
              Ty:{' '}
            </ThemedText>
            {mine.note}
          </ThemedText>
        )
      )}
      {others.map((entry) => (
        <ThemedText key={entry.userId} type="small">
          <ThemedText type="smallBold">{entry.author}</ThemedText>
          {entry.verdict ? ` ${ICON[entry.verdict]} ${PLACE_VERDICT[entry.verdict]}` : ''}
          {entry.note ? `: ${entry.note}` : ''}
        </ThemedText>
      ))}
      {waiting && (
        <ThemedText type="small" themeColor="textSecondary">
          Czeka na wysłanie — pójdzie, gdy będzie internet.
        </ThemedText>
      )}
      {failed && !waiting && <ThemedText type="small" style={styles.error}>Nie zapisano: {failed}</ThemedText>}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, alignItems: 'center' },
  edit: { gap: Spacing.two },
  input: { borderWidth: 1.5, borderRadius: 12, minHeight: 64, padding: Spacing.two, fontSize: 15, textAlignVertical: 'top' },
  error: { color: '#B42318' },
});
