import { type DaySchedule, type EndPointWeather, hourAt, hourLine, type TripDocument, weatherLine } from "@expeditionplan/core";

/**
 * Pogoda w punkcie końcowym przejazdu, pod jego wierszem w planie dnia: prognoza na godzinę dotarcia
 * (koniec przejazdu z silnika, dla oglądanego scenariusza i wariantów) i na cały dzień w celu.
 * Punkty z `endPoints` (core), prognoza z przeglądarki jak dla dni.
 */
export function EndPointLine({ doc, item, weather }: { doc: TripDocument; item: DaySchedule["items"][number]; weather: EndPointWeather | undefined }) {
  if (weather === undefined) return null;
  const source = doc.items.find((each) => each.ref === item.ref);
  const placeRef = source?.leg?.toPlaceRef ?? source?.placeRef;
  const name = placeRef === undefined ? undefined : doc.places.find((each) => each.ref === placeRef)?.name;
  const hour = hourAt(weather, item.end);
  return (
    <p className="ml-31 text-xs text-sea dark:text-teal-300">
      W celu{name ? ` (${name})` : ""}:{" "}
      {hour ? (
        <>
          <span className="font-semibold">
            ok. {item.endLocal} {hourLine(hour)}
          </span>
          {` · dzień ${weatherLine(weather.day)}`}
        </>
      ) : (
        weatherLine(weather.day)
      )}
    </p>
  );
}
