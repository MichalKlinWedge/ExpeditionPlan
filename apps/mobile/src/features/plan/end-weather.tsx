import { type DaySchedule, type EndPointWeather, hourAt, hourLine, type TripDocument, weatherLine } from '@expeditionplan/core';
import type { StyleProp, TextStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';

/**
 * Pogoda w punkcie końcowym przejazdu, pod jego kartą w planie dnia: prognoza na godzinę dotarcia
 * (koniec przejazdu z silnika, dla oglądanego scenariusza i wariantów) i na cały dzień w celu.
 * Z zapisanej prognozy (`useEndPointWeather`) — offline ostatnia pobrana. `style` — kolor na tle innym
 * niż karta (np. „Teraz” na Starcie). Bez `doc` — bez nazwy celu (karta pinezki ma ją w tytule).
 */
export function EndPointLine({ doc, item, weather, style }: { doc?: TripDocument; item: DaySchedule['items'][number]; weather: EndPointWeather | undefined; style?: StyleProp<TextStyle> }) {
  if (weather === undefined) return null;
  const source = doc?.items.find((each) => each.ref === item.ref);
  const placeRef = source?.leg?.toPlaceRef ?? source?.placeRef;
  const name = placeRef === undefined ? undefined : doc?.places.find((each) => each.ref === placeRef)?.name;
  const hour = hourAt(weather, item.end);
  return (
    <ThemedText type="small" themeColor="accent" style={style}>
      {`W celu${name ? ` (${name})` : ''}: `}
      {hour ? (
        <>
          <ThemedText type="smallBold" themeColor="accent" style={style}>
            ok. {item.endLocal} {hourLine(hour)}
          </ThemedText>
          {` · dzień ${weatherLine(weather.day)}`}
        </>
      ) : (
        weatherLine(weather.day)
      )}
    </ThemedText>
  );
}
