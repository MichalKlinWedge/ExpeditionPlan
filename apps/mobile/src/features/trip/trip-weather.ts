import { type DayWeather, endPoints, type EndPointWeather, fetchEndPointWeather, fetchWeather, localToday, type TripDocument, weatherPoints } from '@expeditionplan/core';
import { File, Paths } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';

/**
 * Prognoza dni wyjazdu na telefonie (Open-Meteo, z telefonu — limit per IP). Ostatnia pobrana
 * zostaje w pliku: bez sieci plan pokazuje ją z godziną pobrania. Odświeżenie co 3 godziny.
 * Osobno prognoza w punktach końcowych przejazdów (`endPoints`): dzień i godziny w celu.
 */

type Saved<T> = { fetchedAt: string; days: Record<string, T> };
const REFRESH_MS = 3 * 3600_000;

function saved<T>(file: File): Saved<T> | null {
  try {
    return file.exists ? (JSON.parse(file.textSync()) as Saved<T>) : null;
  } catch {
    return null;
  }
}

/** Zapisana prognoza i jej odświeżenie, gdy starsza niż 3 h albo zmieniły się miejsca (`key`). */
function useSavedForecast<T>(name: string, key: string, empty: boolean, load: () => Promise<Record<string, T>>): Saved<T> | null {
  const file = useMemo(() => new File(Paths.document, name), [name]);
  const [weather, setWeather] = useState<Saved<T> | null>(() => saved<T>(file));

  useEffect(() => {
    if (empty) return;
    const current = saved<T>(file);
    if (current !== null && Date.now() - Date.parse(current.fetchedAt) < REFRESH_MS) return;
    let cancelled = false;
    void load()
      .then(async (days) => {
        if (Object.keys(days).length === 0) return;
        const next = { fetchedAt: new Date().toISOString(), days };
        await file.write(JSON.stringify(next));
        if (!cancelled) setWeather(next);
      })
      .catch(() => undefined); // offline — zostaje zapisana prognoza
    return () => {
      cancelled = true;
    };
    // `key` streszcza punkty — nowe zapytanie tylko przy zmianie miejsc lub dni.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, key]);

  return weather;
}

const at = (point: { lat: number; lng: number }) => `${point.lat.toFixed(2)},${point.lng.toFixed(2)}`;

export function useTripWeather(tripId: string, doc: TripDocument | null): Saved<DayWeather> | null {
  const points = useMemo(() => (doc === null ? [] : weatherPoints(doc)), [doc]);
  const key = points.map((point) => `${point.dayRef}@${at(point)}`).join('|');
  return useSavedForecast(`weather-${tripId}.json`, key, points.length === 0, () => fetchWeather(points, localToday()));
}

/** Zapisana prognoza w celach przejazdów (bez pobierania — pobiera plan dnia), po `itemRef`. */
export function savedEndPointWeather(tripId: string): Record<string, EndPointWeather> | undefined {
  return saved<EndPointWeather>(new File(Paths.document, `weather-ends-${tripId}.json`))?.days;
}

/** Prognoza w celach przejazdów, po `itemRef`: dzień i godziny tego dnia (offline — ostatnia pobrana). */
export function useEndPointWeather(tripId: string, doc: TripDocument | null): Saved<EndPointWeather> | null {
  const points = useMemo(() => (doc === null ? [] : endPoints(doc)), [doc]);
  const key = points.map((point) => `${point.itemRef}@${point.date}@${at(point)}`).join('|');
  return useSavedForecast(`weather-ends-${tripId}.json`, key, points.length === 0, () => fetchEndPointWeather(points, localToday()));
}
