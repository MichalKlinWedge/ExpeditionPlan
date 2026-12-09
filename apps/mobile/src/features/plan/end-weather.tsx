import { type DaySchedule, type EndPointWeather, hourAt, hourLine, type TripDocument, weatherLine } from '@expeditionplan/core';

import { ThemedText } from '@/components/themed-text';

/**
 * Pogoda w punkcie końcowym przejazdu, pod jego kartą w planie dnia: prognoza na godzinę dotarcia
 * (koniec przejazdu z silnika, dla oglądanego scenariusza i wariantów) i na cały dzień w celu.
 * Z zapisanej prognozy (`useEndPointWeather`) — offline ostatnia pobrana.
 */
export function EndPointLine({ doc, item, weather }: { doc: TripDocument; item: DaySchedule['items'][number]; weather: EndPointWeather | undefined }) {
  if (weather === undefined) return null;
  const source = doc.items.find((each) => each.ref === item.ref);
  const placeRef = source?.leg?.toPlaceRef ?? source?.placeRef;
  const name = placeRef === undefined ? undefined : doc.places.find((each) => each.ref === placeRef)?.name;
  const hour = hourAt(weather, item.end);
  return (
    <ThemedText type="small" themeColor="accent">
      {`W celu${name ? ` (${name})` : ''}: `}
      {hour ? (
        <>
          <ThemedText type="smallBold" themeColor="accent">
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
