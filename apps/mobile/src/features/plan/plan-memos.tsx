import { canEditMemo, guessMemoKind, MEMO_KIND, MEMO_KINDS, MEMO_LABEL_MAX, MEMO_SUGGESTIONS, MEMO_VALUE_MAX, MemoInput, type MemoKind, type MemoTarget, maskedMemo, memoLine, memoMapsUrl, memoPhoneUrl, memoRow, memosFor, memoTitle, type PlanMemo } from '@expeditionplan/core';
import { type CachedTrip, removeMemo, saveMemo, uuidv7 } from '@expeditionplan/sync';
import { useState } from 'react';
import { Alert, Clipboard, Linking, Modal, Pressable, ScrollView, StyleSheet, TextInput, ToastAndroid, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { localDb } from '@/lib/local-db';

/**
 * Dopiski do punktu planu i noclegu (`core/plan-memos.ts`, tabela `plan_memos`): PIN do drzwi, kod do
 * skrzynki, dokładny adres, numer pokoju, telefon do gospodarza. Dopisuje się offline (outbox,
 * `saveMemo`), a wysyła po powrocie sieci. W terenie: wartość kopiuje się jednym dotknięciem, kod jest
 * ukryty do dotknięcia „pokaż”, adres otwiera Mapy, numer — telefon.
 */

/** Co telefon wie o dopiskach na tym ekranie; `onChanged` — po zapisie lokalnym (odświeża plan z SQLite). */
export type MemoAccess = { list: PlanMemo[]; userId: string | null; canEditAll: boolean; canWrite: boolean; onChanged: () => void };

/** Okno dopisków: punkt (z dopiskami jego miejsca) albo nocleg. */
export type MemoSubject = { target: MemoTarget; title: string; placeRef?: string; placeName?: string };

const copy = (value: string) => {
  // Schowek z rdzenia React Native — jest w każdym APK, bez nowego modułu natywnego.
  Clipboard.setString(value);
  ToastAndroid.show('Skopiowano', ToastAndroid.SHORT);
};

/** Linie dopisków pod punktem planu; dotknięcie otwiera okno dopisków. */
export function MemoLines({ memos, onPress }: { memos: PlanMemo[]; onPress: () => void }) {
  if (memos.length === 0) return null;
  return (
    <Pressable onPress={onPress} hitSlop={4} style={styles.lines} accessibilityLabel="Dopiski">
      {memos.map((memo) => (
        <ThemedText key={memo.id} type="small" themeColor="accent" numberOfLines={1}>
          📝 {memoLine(memo, 48)}
        </ThemedText>
      ))}
    </Pressable>
  );
}

/** Okno z dopiskami jednego punktu albo noclegu. */
export function MemoSheet({ trip, tripId, subject, access, onClose }: { trip: CachedTrip; tripId: string; subject: MemoSubject | null; access: MemoAccess; onClose: () => void }) {
  return (
    <Modal visible={subject !== null} animationType="slide" onRequestClose={onClose}>
      <SafeAreaProvider>
        <ThemedView style={styles.fill}>
          <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
            <View style={styles.top}>
              <Button label="← Wróć" onPress={onClose} small />
            </View>
            {subject !== null && (
              <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                <ThemedText type="subtitle">📝 {subject.title}</ThemedText>
                <MemoPanel trip={trip} tripId={tripId} subject={subject} access={access} />
              </ScrollView>
            )}
          </SafeAreaView>
        </ThemedView>
      </SafeAreaProvider>
    </Modal>
  );
}

/** Lista dopisków z przyciskami i formularzem — w oknie dopisków i w szczegółach punktu. */
export function MemoPanel({ trip, tripId, subject, access }: { trip: CachedTrip; tripId: string; subject: MemoSubject; access: MemoAccess }) {
  const [editing, setEditing] = useState<{ memo: PlanMemo | null; target: MemoTarget } | null>(null);
  const own = memosFor(access.list, subject.target);
  const atPlace = subject.placeRef === undefined || 'placeRef' in subject.target ? [] : memosFor(access.list, { placeRef: subject.placeRef });
  const mayEdit = (memo: PlanMemo) => access.canWrite && canEditMemo(memo, access.userId, access.canEditAll);
  const row = (memo: PlanMemo) =>
    editing?.memo?.id === memo.id ? (
      <MemoForm key={memo.id} trip={trip} tripId={tripId} memo={memo} target={memo.target} onDone={() => setEditing(null)} onChanged={access.onChanged} />
    ) : (
      <MemoRow key={memo.id} memo={memo} onEdit={mayEdit(memo) ? () => setEditing({ memo, target: memo.target }) : undefined} />
    );
  return (
    <View style={styles.panel}>
      {own.length === 0 && atPlace.length === 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Brak dopisków. Dopisz np. PIN do drzwi, dokładny adres albo telefon do gospodarza — działa też bez sieci.
        </ThemedText>
      )}
      {own.map(row)}
      {atPlace.length > 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Przy miejscu „{subject.placeName ?? 'miejsce'}” (widać przy każdym punkcie tutaj):
        </ThemedText>
      )}
      {atPlace.map(row)}
      {access.canWrite &&
        (editing !== null && editing.memo === null ? (
          <MemoForm
            trip={trip}
            tripId={tripId}
            memo={null}
            target={editing.target}
            choice={subject.placeRef === undefined || 'placeRef' in subject.target ? undefined : { item: subject.target, place: { placeRef: subject.placeRef }, placeName: subject.placeName }}
            onTarget={(target) => setEditing({ memo: null, target })}
            onDone={() => setEditing(null)}
            onChanged={access.onChanged}
          />
        ) : (
          editing === null && <Button small label="+ Dopisek" onPress={() => setEditing({ memo: null, target: subject.target })} />
        ))}
    </View>
  );
}

function MemoRow({ memo, onEdit }: { memo: PlanMemo; onEdit?: () => void }) {
  const [shown, setShown] = useState(false);
  const hidden = memo.kind === 'code' && !shown;
  const phone = memo.kind === 'phone' ? memoPhoneUrl(memo.value) : null;
  const title = memoTitle(memo);
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      {title !== '' && <ThemedText type="small" themeColor="textSecondary">{title}</ThemedText>}
      {/* Dotknięcie wartości kopiuje ją (kod — tylko odsłonięty); przytrzymanie zaznacza tekst. */}
      <Pressable onPress={() => (hidden ? setShown(true) : copy(memo.value))} accessibilityLabel={hidden ? `Pokaż: ${title}` : `Kopiuj: ${title}`}>
        <ThemedText type={memo.kind === 'code' ? 'subtitle' : 'default'} selectable={!hidden}>
          {hidden ? maskedMemo(memo.value) : memo.value}
        </ThemedText>
      </Pressable>
      <View style={styles.buttons}>
        {memo.kind === 'code' && <Button small label={shown ? 'ukryj' : 'pokaż'} onPress={() => setShown(!shown)} />}
        <Button small label="Kopiuj" onPress={() => copy(memo.value)} />
        {memo.kind === 'address' && <Button small label="Mapy" onPress={() => void Linking.openURL(memoMapsUrl(memo.value))} />}
        {phone !== null && <Button small label="Zadzwoń" onPress={() => void Linking.openURL(phone)} />}
        {onEdit && <Button small label="zmień" onPress={onEdit} />}
      </View>
    </ThemedView>
  );
}

function MemoForm({
  trip,
  tripId,
  memo,
  target,
  choice,
  onTarget,
  onDone,
  onChanged,
}: {
  trip: CachedTrip;
  tripId: string;
  memo: PlanMemo | null;
  target: MemoTarget;
  /** Nowy dopisek przy punkcie może trafić do jego miejsca (np. adres widoczny przy każdym punkcie tam). */
  choice?: { item: MemoTarget; place: MemoTarget; placeName?: string | undefined };
  onTarget?: (target: MemoTarget) => void;
  onDone: () => void;
  onChanged: () => void;
}) {
  const theme = useTheme();
  const [label, setLabel] = useState(memo?.label ?? '');
  const [value, setValue] = useState(memo?.value ?? '');
  const [kind, setKind] = useState<MemoKind | null>(memo?.kind ?? null);
  const [message, setMessage] = useState('');
  const chosen = kind ?? guessMemoKind(label, value);
  const input = { color: theme.text, borderColor: theme.backgroundSelected };
  const save = () => {
    const parsed = MemoInput.safeParse({ label, value, kind: chosen });
    if (!parsed.success) {
      setMessage(parsed.error.issues[0]?.message ?? 'Popraw dopisek.');
      return;
    }
    try {
      saveMemo(localDb, memoRow(tripId, memo?.id ?? uuidv7(), target, parsed.data, trip.ids));
      onDone();
      onChanged();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const remove = () =>
    Alert.alert('Usunąć dopisek?', memo === null ? '' : memoLine(memo), [
      { text: 'Anuluj', style: 'cancel' },
      {
        text: 'Usuń',
        style: 'destructive',
        onPress: () => {
          try {
            removeMemo(localDb, tripId, memo!.id);
            onDone();
            onChanged();
          } catch (e) {
            setMessage(e instanceof Error ? e.message : String(e));
          }
        },
      },
    ]);
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      {memo === null && choice !== undefined && onTarget !== undefined && (
        <View style={styles.chips}>
          <Chip compact active={!('placeRef' in target)} label="do punktu" onPress={() => onTarget(choice.item)} />
          <Chip compact active={'placeRef' in target} label={`do miejsca${choice.placeName ? ` „${choice.placeName}”` : ''}`} onPress={() => onTarget(choice.place)} />
        </View>
      )}
      {memo === null && (
        <View style={styles.chips}>
          {MEMO_SUGGESTIONS.map((each) => (
            <Chip
              key={each.label}
              compact
              active={label === each.label}
              label={each.label}
              onPress={() => {
                setLabel(each.label);
                setKind(each.kind);
              }}
            />
          ))}
        </View>
      )}
      <TextInput value={label} onChangeText={setLabel} maxLength={MEMO_LABEL_MAX} placeholder="Etykieta (np. PIN do drzwi)" placeholderTextColor={theme.textSecondary} style={[styles.input, input]} />
      <TextInput
        value={value}
        onChangeText={setValue}
        maxLength={MEMO_VALUE_MAX}
        multiline={chosen === 'text' || chosen === 'address'}
        keyboardType={chosen === 'phone' ? 'phone-pad' : 'default'}
        autoCapitalize={chosen === 'code' ? 'none' : 'sentences'}
        autoCorrect={chosen !== 'code'}
        placeholder="Treść"
        placeholderTextColor={theme.textSecondary}
        style={[styles.input, input, (chosen === 'text' || chosen === 'address') && styles.multiline]}
      />
      <View style={styles.chips}>
        {MEMO_KINDS.map((each) => (
          <Chip key={each} compact active={chosen === each} label={MEMO_KIND[each]} onPress={() => setKind(each)} />
        ))}
      </View>
      {message !== '' && (
        <ThemedText type="small" style={styles.error}>
          {message}
        </ThemedText>
      )}
      <View style={styles.buttons}>
        <Button small variant="primary" label="Zapisz" onPress={save} />
        <Button small label="Anuluj" onPress={onDone} />
        {memo !== null && <Button small danger label="Usuń" onPress={remove} />}
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { flexDirection: 'row', paddingHorizontal: Spacing.four, paddingVertical: Spacing.three },
  content: { gap: Spacing.three, padding: Spacing.four, paddingTop: 0 },
  panel: { gap: Spacing.two },
  lines: { gap: 2 },
  card: { borderRadius: 12, padding: Spacing.three, gap: Spacing.two },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: Spacing.two, paddingVertical: Spacing.one, fontSize: 16 },
  multiline: { minHeight: 64, textAlignVertical: 'top' },
  error: { color: '#D92D20' },
});
