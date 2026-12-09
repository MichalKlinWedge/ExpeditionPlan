import { dayMap, type DayMap as DayMapData, type DaySchedule, type EndPointWeather, type MapPin, type PlanItem, type TripDocument, withoutDone } from '@expeditionplan/core';
import { Camera, type CameraRef, Map as MapView, UserLocation } from '@maplibre/maplibre-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { DayLines, hasTransit, MapToggle, MapToggles, PinCard, PinMarkers, withoutTransit } from '@/features/map/map-parts';
import { useMapStyle } from '@/features/map/map-style';
import { EndPointLine } from '@/features/plan/end-weather';
import { useTheme } from '@/hooks/use-theme';

/**
 * Kwadratowa mapa nad planem dnia: pinezki z numerami kolejności z silnika (ta sama `dayMap` co
 * na webie i w zakładce Mapa), trasy przejazdów i własna pozycja. Dotknięcie pinezki pokazuje
 * punkty w tym miejscu, „Nawiguj” i — gdy miejsce ma przewodnik — „Poczytaj / Posłuchaj”. Kafle z pobranej mapy offline działają bez sieci.
 * Wybrana pinezka i numery na liście punktów to ten sam stan w planie dnia: dotknięcie pinezki
 * przewija plan do pierwszego punktu w tym miejscu (`showInPlan` w `plan-screen.tsx`).
 */

/**
 * Numery i pinezki dnia dla listy punktów i mapy. `refs` to kolejność z silnika w jednym napisie,
 * więc przelicza się przy zmianie planu dnia, a nie przy każdym odświeżeniu „teraz”.
 */
export function useDayStops(doc: TripDocument, refs: string, baseRef: string | undefined) {
  return useMemo(() => {
    const map = dayMap(doc, refs === '' ? [] : refs.split(','), { baseRef });
    return { map, pinOf: new Map(map.pins.flatMap((pin) => pin.stops.map((stop) => [stop.ref, pin] as const))) };
  }, [doc, refs, baseRef]);
}

type Props = {
  dayRef: string;
  schedule: DaySchedule;
  /** Mapa z kolejności dnia: te same numery co na liście punktów. */
  full: DayMapData;
  selected: string | null;
  onSelect: (placeRef: string | null) => void;
  /** Punkt wybrany na liście: mapa przesuwa się do niego. Nowy obiekt przy każdym dotknięciu. */
  focus: { lng: number; lat: number } | null;
  /** Wybrane warianty: inny wariant to inne pinezki, więc nowy widok dopasowany do nich. */
  variantsKey: string;
  /** Miejsca z przewodnikiem: `placeRef` → punkt (`guidedPlaces`). */
  guides?: Map<string, PlanItem>;
  onGuide?: (item: PlanItem, play: boolean) => void;
  /** Atrakcje „po drodze i w pobliżu” dnia (`extraPins`): gwiazdki bez numerów; „Szczegóły” rozwija ich listę pod dniem. */
  extras?: MapPin[];
  /** „Szczegóły” w karcie gwiazdki: klucz `extra:<id>`. */
  onExtra?: (ref: string) => void;
  /**
   * Palec na mapie (`true`) i po podniesieniu wszystkich (`false`). Plan wyłącza wtedy „pociągnij,
   * żeby odświeżyć”: SwipeRefreshLayout nie słucha `requestDisallowInterceptTouchEvent` mapy i przy
   * planie przewiniętym na górę zabierał ruch dwóch palców — zoom nie działał.
   */
  onTouching?: (touching: boolean) => void;
  /** Prognoza w celach przejazdów (po `ref` punktu) — w karcie pinezki celu, pod przejazdem. */
  endWeather?: Record<string, EndPointWeather>;
};

export function DayMap({ dayRef, schedule, full, selected, onSelect, focus, variantsKey, guides, onGuide, extras = [], onExtra, onTouching, endWeather }: Props) {
  const theme = useTheme();
  const mapStyle = useMapStyle();
  const camera = useRef<CameraRef>(null);
  const [showTransit, setShowTransit] = useState(false);
  // Odhaczone w terenie („Zrobione”) — domyślnie znikają z mapy, przełącznik pokazuje je z powrotem.
  const [hideDone, setHideDone] = useState(true);
  const doneRefs = new Set(schedule.items.filter((item) => item.done).map((item) => item.ref));
  const transit = hasTransit(full);
  // Punkt wybrany na liście bywa dojazdem: wtedy dojazd widać mimo wyłączonego przełącznika.
  const transitChosen = full.pins.some((each) => each.placeRef === selected && each.transit);
  // Dzień złożony z samego dojazdu — pokazujemy go mimo wyłączonego przełącznika.
  const shown = showTransit || transitChosen || full.pins.every((pin) => pin.transit);
  const dayView = withoutTransit(hideDone ? withoutDone(full, doneRefs) : full, shown);
  const view = extras.length === 0 ? dayView : { ...dayView, pins: [...dayView.pins, ...extras] };
  const times = new Map(schedule.items.map((item) => [item.ref, item.startLocal]));

  useEffect(() => {
    if (focus !== null) camera.current?.flyTo({ center: [focus.lng, focus.lat], duration: 500 });
  }, [focus]);

  // Widok startowy z całego dnia, także z tym, co zrobione: odhaczenie punktu nie przestawia mapy,
  // a gdy wszystko zrobione i ukryte, mapa zostaje (z przełącznikiem).
  const whole = withoutTransit(full, shown).pins;
  const framed = extras.length === 0 || whole.length === 0 ? whole : [...whole, ...extras];
  if (framed.length === 0) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        Żaden punkt tego dnia nie ma miejsca ze współrzędnymi — mapy dnia nie będzie.
      </ThemedText>
    );
  }

  const lngs = framed.map((pin) => pin.lng);
  const lats = framed.map((pin) => pin.lat);
  const start =
    lngs.length === 1
      ? { center: [lngs[0]!, lats[0]!] as [number, number], zoom: 14 }
      : { bounds: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)] as [number, number, number, number], padding: { top: 40, right: 40, bottom: 40, left: 40 } };
  const pin = view.pins.find((each) => each.placeRef === selected) ?? null;

  return (
    <View style={styles.wrap}>
      <View
        style={[styles.square, { borderColor: theme.backgroundSelected }]}
        onTouchStart={() => onTouching?.(true)}
        onTouchEnd={(event) => event.nativeEvent.touches.length === 0 && onTouching?.(false)}
        onTouchCancel={() => onTouching?.(false)}>
        {/* Nowy dzień albo przełączony dojazd = nowa mapa z widokiem dopasowanym do pinezek. */}
        {/* Jawne `dragPan`: tylko wtedy mapa na Androidzie zabiera dotyk przewijaniu strony. Bez tego strona łapie ruch w pionie. */}
        <MapView key={`${dayRef}:${variantsKey}:${shown}`} mapStyle={mapStyle} androidView="surface" dragPan onPress={() => onSelect(null)}>
          <Camera ref={camera} initialViewState={start} />
          <UserLocation accuracy />
          <DayLines lines={view.lines} id="plan-day" />
          <PinMarkers pins={view.pins} selected={selected} onSelect={onSelect} guided={guides === undefined ? undefined : new Set(guides.keys())} />
        </MapView>
        {(transit || doneRefs.size > 0) && (
          <MapToggles>
            {transit && (
              <MapToggle
                label="✈ Dojazd i powrót"
                value={showTransit || transitChosen}
                onChange={(value) => {
                  setShowTransit(value);
                  if (!value && transitChosen) onSelect(null);
                }}
              />
            )}
            {doneRefs.size > 0 && <MapToggle label={`✓ Ukryj zrobione (${doneRefs.size})`} value={hideDone} onChange={setHideDone} />}
          </MapToggles>
        )}
      </View>
      {pin ? (
        <PinCard
          pin={pin}
          times={times}
          onClose={() => onSelect(null)}
          small
          onExtra={onExtra}
          stopExtra={(ref) => {
            const item = schedule.items.find((each) => each.ref === ref);
            return item === undefined ? null : <EndPointLine item={item} weather={endWeather?.[ref]} />;
          }}
          guide={(() => {
            const item = guides?.get(pin.placeRef);
            return item === undefined || onGuide === undefined ? undefined : { onRead: () => onGuide(item, false), onListen: () => onGuide(item, true) };
          })()}
        />
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          Numery = kolejność dnia{extras.length > 0 ? ', ★ = atrakcje po drodze i w pobliżu' : ''}. Dotknij pinezki, żeby nawigować.
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two },
  square: { width: '100%', aspectRatio: 1, borderRadius: 12, borderWidth: 1, overflow: 'hidden' },
});
