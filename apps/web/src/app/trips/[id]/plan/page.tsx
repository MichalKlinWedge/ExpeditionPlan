import type { Metadata } from "next";
import { checkLegEnds, dayChip, dayPrograms, DRAFT_PREFIX, type GuideRow, guideFor, isDraft, LEG_END_SOURCE, memoriesOf, memorySummary, type PlaceMemoryRow, type PlaceMemorySummary, placesOffMap, vaultDocument, type VaultDocument, memosFromRows } from "@expeditionplan/core";
import { dbLoadError, type PullPayload, refIndex, stateFromPayload } from "@expeditionplan/sync";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { groundTrip, routeTrip } from "@/app/actions";
import { describeTrip } from "@/app/guide-actions";
import { EditToggle } from "@/components/edit-toggle";
import { DayOrder } from "@/components/day-order";
import { LegEndsCheck, type LegEndsRow } from "@/components/leg-ends-check";
import { editMode } from "@/lib/edit-mode";
import { PlacePinner } from "@/components/place-pinner";
import { PlanActionButton } from "@/components/plan-action-button";
import { CoverageInfo, PlanPageGrid, PlanView } from "@/components/plan-view";
import type { PlanPhoto } from "@/components/item-photo-dialog";
import { journalCards } from "@/lib/journal";
import { Loading, Shell } from "@/components/shell";
import { PageHeader } from "@/components/page-header";
import { aiAccessError } from "@/lib/ai";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Plan dzień po dniu — Expedition Planner" };

/**
 * Plan dzień po dniu. Dane idą tą samą drogą co na telefon: `pull_changes` → `stateFromPayload`
 * (dokument + zdarzenia z trasy), a harmonogram liczy silnik w przeglądarce.
 */
// „Uzupełnij współrzędne” i „Przelicz przejazdy” (akcje serwera na tej stronie) trwają do ok. 2 min.
export const maxDuration = 300;

export default function PlanPage(props: PageProps<"/trips/[id]/plan">) {
  return (
    <Shell>
      <Suspense fallback={<Loading />}>
        <Plan params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </Shell>
  );
}

async function Plan({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const wantsEdit = await editMode();
  const { day } = await searchParams;
  const { supabase, userId } = await requireUser(`/trips/${id}/plan`);
  // Pamięć miejsc (RLS: moje wpisy i te o miejscach z moich wyjazdów) — oceny przy punktach; jej błąd nie blokuje planu.
  const [{ data, error }, membership, aiDenied, memories] = await Promise.all([
    supabase.rpc("pull_changes", { p_trip: id, p_since: 0 }),
    supabase.from("my_trips").select("role").eq("id", id).maybeSingle(),
    aiAccessError(),
    supabase.from("place_memories").select("id, user_id, author_name, name, lat, lng, verdict, note, updated_at").limit(5000),
  ]);
  if (error) return <p className="text-sm msg-error">{dbLoadError(error)}</p>;
  if (data === null) notFound();
  let state: ReturnType<typeof stateFromPayload>;
  try {
    state = stateFromPayload(data as PullPayload);
  } catch (e) {
    return <p className="text-sm msg-error">Plan w bazie nie przechodzi walidacji: {e instanceof Error ? e.message : String(e)}</p>;
  }
  const canEdit = membership.data?.role === "owner" || membership.data?.role === "editor";
  // Domyślnie podgląd; edycja po „Edytuj” (wspólny tryb edycji).
  const editing = canEdit && wantsEdit;
  const ids = refIndex((data as { tables: Parameters<typeof refIndex>[0] }).tables);
  // Punkty z gotowym przewodnikiem (własnym albo swojego miejsca) — znaczek 📖 w planie.
  const guides = (data as { tables: { audio_guides?: GuideRow[] } }).tables.audio_guides ?? [];
  const guided = state.doc.items.flatMap((item) => {
    const placeRef = item.leg?.toPlaceRef ?? item.placeRef;
    return guideFor(guides, ids[item.ref], placeRef === undefined ? undefined : ids[placeRef]) === null ? [] : [item.ref];
  });
  // Zdjęcia z dziennika przy punktach (`itemRef` → zdjęcia po czasie, podpisane adresy) — miniatury i „📷” w wierszu planu.
  const refById = new Map(Object.entries(ids).map(([ref, rowId]) => [rowId, ref]));
  const photos: Record<string, PlanPhoto[]> = {};
  for (const card of await journalCards(supabase, data as PullPayload, userId, (row) => row.item_id !== null && refById.has(row.item_id))) {
    const ref = card.itemId === null || card.photoPath === null ? undefined : refById.get(card.itemId);
    if (ref !== undefined) (photos[ref] ??= []).push({ id: card.id, url: card.url, body: card.body, author: card.author });
  }
  // Oceny „warto / nie warto” i notatki miejsc planu (`placeRef` → podsumowanie), tylko miejsca z jakimś wpisem.
  const memoryRows: PlaceMemoryRow[] = memories.data ?? [];
  const placeMemories: Record<string, PlaceMemorySummary> = Object.fromEntries(
    state.doc.places.flatMap((place) => {
      const at: [number, number] | undefined = place.lat !== undefined && place.lng !== undefined ? [place.lng, place.lat] : undefined;
      const summary = memorySummary(memoriesOf({ name: place.name, ...(at ? { at } : {}) }, memoryRows), userId);
      return summary.entries.length > 0 ? [[place.ref, summary]] : [];
    }),
  );
  // Dopiski uczestników (PIN, adres, telefon) przy punktach i noclegu — dopisuje każdy członek wyjazdu.
  const memos = memosFromRows((data as PullPayload).tables.plan_memos ?? [], new Map(Object.entries(ids).map(([ref, rowId]) => [rowId, ref])));
  // Dokumenty rezerwacji z sejfu do okna rezerwacji (RLS już odcięło te, których ktoś nie widzi).
  const bookingDocuments = ((data as PullPayload).tables.documents ?? []).map((row) => vaultDocument(row as Record<string, unknown>)).filter((each): each is VaultDocument => each !== null && each.bookingId !== null);
  // Szkic AI to osobny wyjazd: pasek mówi, że plan, z którego powstał, jest nietknięty, i prowadzi do porównania.
  const title = state.doc.trip.title;
  const source = isDraft({ title })
    ? ((await supabase.from("my_trips").select("id, title, role").eq("title", title.slice(DRAFT_PREFIX.length))).data ?? []).find((each) => each.role === "owner" || each.role === "editor")
    : undefined;
  // „Sprawdź skąd i dokąd”: liczone tutaj (czysty core), zapis wybranych w `saveLegEnds`; nowe miejsca dostają ref dopiero przy zapisie.
  const legEnds = editing ? checkLegEnds(state.doc, () => "podglad") : null;
  const legEndRows: LegEndsRow[] = (legEnds?.gaps ?? []).map((gap) => {
    const day = state.doc.days.find((each) => each.ref === gap.dayRef);
    return {
      itemRef: gap.itemRef,
      title: gap.title,
      day: day === undefined ? "" : dayChip(day.date),
      ends: gap.missing.map((end) => {
        const found = legEnds!.proposals.find((each) => each.itemRef === gap.itemRef && each.end === end);
        return {
          end,
          ...(found !== undefined
            ? { proposal: { key: found.key, place: found.place.name, created: found.created, pinned: found.pinned, source: LEG_END_SOURCE[found.source], ...(found.detail !== undefined ? { detail: found.detail } : {}) } }
            : {}),
        };
      }),
    };
  });
  return (
    <PlanPageGrid
      header={
        <div className="flex flex-col gap-4">
          <PageHeader
            back={{ href: `/trips/${id}`, label: state.doc.trip.title }}
            title={
              <>
                Plan dzień po dniu
                <CoverageInfo doc={state.doc} />
              </>
            }
          />
          {isDraft({ title }) && (
            <div className="panel-ai flex flex-col gap-2 p-3 text-sm">
              <p>
                <strong>To szkic AI</strong> — osobny wyjazd z „Zaplanuj z AI”.{" "}
                {source ? `Twój plan „${source.title}” jest nietknięty; punkty ze szkicu przenosisz do niego na porównaniu.` : "Plan, z którego powstał, jest nietknięty."}
              </p>
              {source?.id && (
                <div className="flex flex-wrap gap-2">
                  <Link href={`/trips/${source.id}/compare?draft=${id}`} className="btn-secondary btn-sm">
                    Porównaj z planem i przenieś punkty
                  </Link>
                  <Link href={`/trips/${source.id}/plan`} className="btn-secondary btn-sm">
                    Twój plan
                  </Link>
                </div>
              )}
            </div>
          )}
          {editing && <PlacePinner tripId={id} places={placesOffMap(state.doc).flatMap((place) => (ids[place.ref] ? [{ ...place, id: ids[place.ref]! }] : []))} />}
        </div>
      }
      // Narzędzia edycji pod „Zakończ edycję”, przy prawej krawędzi, obok scenariusza i dni.
      actions={
        <>
          <div className="flex items-center gap-3">
            <Link href={`/trips/${id}/print`} className="btn-secondary btn-sm">
              Wydruk / PDF
            </Link>
            {canEdit && <EditToggle editing={editing} />}
          </div>
          {editing && (
            <>
              <PlanActionButton end run={groundTrip.bind(null, id)} label="Uzupełnij współrzędne miejsc" note="Miejsca: © OpenStreetMap, Geoapify" />
              <DayOrder tripId={id} programs={dayPrograms(state.doc)} />
              <LegEndsCheck tripId={id} rows={legEndRows} checked={legEnds?.checked ?? 0} withoutLeg={legEnds?.withoutLeg.length ?? 0} />
              <PlanActionButton end run={routeTrip.bind(null, id)} label="Przelicz przejazdy (trasy z mapy)" note="Trasy: © openrouteservice.org, dane © OpenStreetMap" />
              <PlanActionButton end ai run={describeTrip.bind(null, id)} label="Przygotuj brakujące opisy" note="Z Wikipedii (CC BY-SA 4.0) i Wikimedia Commons; streszczenie AI" />
              <Link href={`/trips/${id}/places`} className="btn-secondary btn-sm">
                Wszystkie miejsca: nazwy i współrzędne →
              </Link>
            </>
          )}
        </>
      }>
      <PlanView
        beside
        // Nowa wersja danych z serwera = nowy stan widoku (patrz `useRefreshOnReturn`); nagłówek i narzędzia
        // (z wynikiem ostatniej akcji) są poza nim, w `PlanPageGrid`.
        key={(data as { version: number }).version}
        state={state}
        tripId={id}
        ids={ids}
        canEdit={editing}
        itemBase={`/trips/${id}/item/`}
        guided={guided}
        initialDay={typeof day === "string" ? day : undefined}
        bookingDocuments={bookingDocuments}
        extrasAi={aiDenied === null}
        placeMemories={placeMemories}
        memos={{ tripId: id, list: memos, userId, canEditAll: canEdit }}
        canCheck={canEdit}
        photos={photos}
      />
    </PlanPageGrid>
  );
}
