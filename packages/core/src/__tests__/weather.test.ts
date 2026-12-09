import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { TripDocument } from '../schemas/trip-document.ts';
import { badWeather, endPoints, fetchEndPointWeather, fetchWeather, hourAt, hourLine, weatherLine, weatherPoints, weatherVariantHint } from '../weather.ts';

const maroko = TripDocument.parse(JSON.parse(readFileSync(fileURLToPath(new URL('../../../../fixtures/plans/maroko/plan.json', import.meta.url)), 'utf8')));

describe('pogoda dni wyjazdu', () => {
  it('każdy dzień ma miejsce (baza albo pierwszy punkt)', () => {
    const points = weatherPoints(maroko);
    expect(points.map((point) => point.dayRef)).toEqual([...maroko.days].sort((a, b) => a.date.localeCompare(b.date)).map((day) => day.ref));
    // Maroko, nie Wrocław (lotnisko wylotu jest pierwszym punktem dnia 1, ale baza dnia jest w Marakeszu).
    expect(points[0]!.lat).toBeLessThan(36);
  });

  it('jedno zapytanie dla wielu miejsc; dni poza horyzontem pominięte', async () => {
    const points = weatherPoints(maroko);
    const today = points[1]!.date;
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      const lats = new URL(url).searchParams.get('latitude')!.split(',');
      const dates = points.filter((point) => point.date >= today).map((point) => point.date);
      const daily = { time: dates, temperature_2m_max: dates.map(() => 21.4), temperature_2m_min: dates.map(() => 12.6), precipitation_sum: dates.map(() => 3.2), precipitation_probability_max: dates.map(() => 70), wind_speed_10m_max: dates.map(() => 18), weather_code: dates.map(() => 61) };
      return new Response(JSON.stringify(lats.map(() => ({ daily }))));
    }) as unknown as typeof fetch;
    const forecast = await fetchWeather(points, today, fake);
    expect(urls).toHaveLength(1);
    expect(Object.keys(forecast)).not.toContain(points[0]!.dayRef);
    const day = forecast[points[1]!.dayRef]!;
    expect(weatherLine(day)).toBe('🌧️ 13–21°C · deszcz 3,2 mm (70%)');
    expect(badWeather(day)).toBe(true);
  });

  it('zła pogoda w dniu z wariantem pogodowym podpowiada wariant B', () => {
    const doc = TripDocument.parse({
      ...maroko,
      variantGroups: [...maroko.variantGroups, { ref: 'g-deszcz', scope: 'day', dayRef: 'd3', title: 'Plan na deszcz', conditionKind: 'weather' }],
      variants: [...maroko.variants, { ref: 'v-a', groupRef: 'g-deszcz', label: 'Słońce' }, { ref: 'v-b', groupRef: 'g-deszcz', label: 'Deszcz: medyna' }],
    });
    const rainy = { date: '2026-12-28', tMin: 12, tMax: 16, precipMm: 6, precipProb: 80, windKmh: 20, code: 63 };
    expect(weatherVariantHint(doc, 'd3', rainy)).toMatchObject({ variant: 'Deszcz: medyna', variantRef: 'v-b' });
    expect(weatherVariantHint(doc, 'd3', { ...rainy, precipMm: 0, precipProb: 10, code: 0 })).toBeNull();
  });

  it('punkty końcowe: cel przejazdu daleko od miejsca dnia, bez powrotów do bazy', () => {
    const points = endPoints(maroko);
    expect(points.length).toBeGreaterThan(0);
    const days = new Map(weatherPoints(maroko).map((point) => [point.dayRef, point]));
    for (const point of points) {
      const item = maroko.items.find((each) => each.ref === point.itemRef)!;
      expect(item.kind).toBe('transport');
      const here = days.get(point.dayRef)!;
      const far = Math.hypot(point.lat - here.lat, point.lng - here.lng) > 0.05;
      expect(far || item.leg?.mode === 'hike').toBe(true);
    }
  });

  it('prognoza w celu: dzień i godzina przyjazdu w strefie celu', async () => {
    const point = { itemRef: 'i1', dayRef: 'd1', date: '2026-12-10', lat: 43.5, lng: 16.44 };
    const offset = 3600;
    const midnight = Date.parse('2026-12-10T00:00:00Z') / 1000 - offset;
    const hours = Array.from({ length: 48 }, (_, index) => midnight - 24 * 3600 + index * 3600);
    let url = '';
    const fake = (async (address: string) => {
      url = address;
      return new Response(
        JSON.stringify({
          utc_offset_seconds: offset,
          daily: { time: [midnight - 86_400, midnight], temperature_2m_max: [9, 16.6], temperature_2m_min: [1, 8.2], precipitation_sum: [0, 4], precipitation_probability_max: [0, 80], wind_speed_10m_max: [5, 20], weather_code: [0, 63] },
          hourly: { time: hours, temperature_2m: hours.map((_, index) => index), precipitation: hours.map(() => 0.5), precipitation_probability: hours.map(() => 70), wind_speed_10m: hours.map(() => 35), weather_code: hours.map(() => 61) },
        }),
      );
    }) as unknown as typeof fetch;
    const forecast = await fetchEndPointWeather([point], '2026-12-09', fake);
    expect(url).toContain('timeformat=unixtime');
    const weather = forecast.i1!;
    expect(weather.day).toMatchObject({ tMin: 8, tMax: 17, precipProb: 80 });
    expect(weather.hours).toHaveLength(24);
    // 15:20 czasu celu (UTC+1) = 14:20 UTC → godzina 15:00 lokalnie, 39. godzina serii.
    const hour = hourAt(weather, Date.parse('2026-12-10T14:20:00Z'))!;
    expect(hour.temp).toBe(39);
    expect(hourLine(hour)).toBe('🌧️ 39°C · deszcz 70%, 0,5 mm · wiatr 35 km/h');
    expect(hourAt(weather, Date.parse('2026-12-11T02:00:00Z'))).toBeUndefined();
  });
});
