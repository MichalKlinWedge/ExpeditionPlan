import { canRatePlace, capitalized, memoriesOf, memorySummary, type PlaceMemoryRow, placeVisitYears, type TripDocument, type VisitedPlaceRow, visitLabel } from "@expeditionplan/core";
import Link from "next/link";

import { PlaceMemory } from "@/components/place-memory";
import { loadVisited } from "@/lib/places-across";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * „Czy warto?” na karcie punktu: ocena „warto / nie warto” i notatka miejsca punktu (przejazd: jego cel) — ta sama
 * pamięć miejsc co na „Miejscach” i „Wszystkich miejscach” (`PlaceMemory`). Ocena po wizycie (`canRatePlace`
 * z `my_visited_places`), notatka zawsze; głos osoby, więc bez trybu edycji. Błąd wczytania ocen chowa kartę.
 */
export async function ItemPlaceMemory({ supabase, userId, tripId, doc, ids, placeRef, itemRef, itemTitle }: { supabase: Supabase; userId: string; tripId: string; doc: TripDocument; ids: Record<string, string>; placeRef: string | undefined; itemRef: string; itemTitle: string }) {
  const place = placeRef === undefined ? undefined : doc.places.find((each) => each.ref === placeRef);
  const placeId = placeRef === undefined ? undefined : ids[placeRef];
  if (place === undefined || placeId === undefined || place.name.trim() === "") return null;
  const [memories, visited] = await Promise.all([
    supabase.from("place_memories").select("id, user_id, author_name, name, lat, lng, verdict, note, updated_at").limit(5000),
    loadVisited(supabase).catch((): VisitedPlaceRow[] => []),
  ]);
  if (memories.error) return null;
  const at: [number, number] | undefined = place.lat !== undefined && place.lng !== undefined ? [place.lng, place.lat] : undefined;
  const where = { name: place.name, ...(at ? { at } : {}) };
  const rows: PlaceMemoryRow[] = memories.data ?? [];
  const years = placeVisitYears(where, visited);

  return (
    <section className="card flex flex-col gap-2 p-4 text-sm">
      <div className="card-title flex flex-wrap items-center justify-between gap-2">
        <h2>Czy warto?{place.name !== itemTitle ? ` ${place.name}` : ""}</h2>
        <Link href={`/trips/${tripId}/places?miejsce=${encodeURIComponent(place.ref)}&wroc=${encodeURIComponent(`/trips/${tripId}/item/${encodeURIComponent(itemRef)}`)}`} className="btn-mini">
          w „Miejscach”
        </Link>
      </div>
      <p className="text-xs text-zinc-500">
        {years.length > 0 && `${capitalized(visitLabel(years)!)}. `}Każdy uczestnik ocenia za siebie. Oceny i notatki widać też w innych wyjazdach z tym miejscem i bierze je pod uwagę „Zaplanuj z AI”.
      </p>
      <PlaceMemory placeId={placeId} summary={memorySummary(memoriesOf(where, rows), userId)} canRate={canRatePlace(where, visited)} />
    </section>
  );
}
