import type { CachedTrip } from '@expeditionplan/sync';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { ItemPhotos } from '@/features/trip/journal-view';

/** Zdjęcia punktu (wpisy dziennika z jego `item_id`) wśród wierszy dziennika telefonu — liczba na karcie planu. */
export function itemPhotoCount(trip: CachedTrip, itemRef: string): number {
  const itemId = trip.ids[itemRef];
  if (itemId === undefined) return 0;
  return (trip.live.journal as unknown as { item_id: string | null; photo_path: string | null }[]).filter((row) => row.item_id === itemId && row.photo_path != null).length;
}

/**
 * Okno „📷” z karty punktu w planie dnia: te same zdjęcia i dodawanie co w szczegółach punktu (`ItemPhotos`), offline
 * przez kolejkę zdjęć. Punkt bez zdjęć otwiera od razu nowy wpis (aparat albo galeria).
 */
export function ItemPhotoSheet({ trip, tripId, itemRef, userId, canEditAll, onChanged, onClose }: { trip: CachedTrip; tripId: string; itemRef: string | null; userId: string | null; canEditAll: boolean; onChanged: () => void; onClose: () => void }) {
  const title = itemRef === null ? '' : (trip.state.doc.items.find((each) => each.ref === itemRef)?.title ?? 'Punkt');
  return (
    <Modal visible={itemRef !== null} animationType="slide" onRequestClose={onClose}>
      <SafeAreaProvider>
        <ThemedView style={styles.fill}>
          <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
            <View style={styles.top}>
              <Button label="← Wróć" onPress={onClose} small />
            </View>
            {itemRef !== null && (
              <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                <ThemedText type="subtitle">📷 {title}</ThemedText>
                <ItemPhotos trip={trip} tripId={tripId} itemRef={itemRef} userId={userId} canEditAll={canEditAll} onChanged={onChanged} startWriting={itemPhotoCount(trip, itemRef) === 0} />
              </ScrollView>
            )}
          </SafeAreaView>
        </ThemedView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { flexDirection: 'row', paddingHorizontal: Spacing.four, paddingVertical: Spacing.three },
  content: { gap: Spacing.three, padding: Spacing.four, paddingTop: 0, paddingBottom: Spacing.six },
});
