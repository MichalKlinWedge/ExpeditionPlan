import type { Metadata } from "next";
import { carFromRow, FORMALITIES, instantToZoned, MEMBER_ROLE } from "@expeditionplan/core";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { CarSplit } from "@/components/car-split";
import { Formalities } from "@/components/formalities";
import { EditToggle } from "@/components/edit-toggle";
import { editMode } from "@/lib/edit-mode";
import { InviteForm, RemoveTripForm, TravelerList } from "@/components/forms";
import { KnownAccounts } from "@/components/known-accounts";
import { type InviteStat, type MemberStat, MemberStats } from "@/components/member-stats";
import { PublicShare } from "@/components/public-share";
import { Loading, Shell } from "@/components/shell";
import { PageHeader } from "@/components/page-header";
import { requireUser } from "@/lib/auth";
import { tripDates } from "@/lib/labels";
import { mailConfigured } from "@/lib/mail";
import type { KnownAccount } from "@/app/share-actions";

export const metadata: Metadata = { title: "Uczestnicy i dostęp — Expedition Planner" };

/**
 * Uczestnicy i dostęp: kto jedzie (uczestnicy), kto z kim jedzie autem, kto ma dostęp do planu (role), zaproszenie linkiem,
 * publiczny link „tylko podgląd” i na dole usunięcie wyjazdu (właściciel) albo wyjście z niego.
 * Organizator widzi też statystyki dostępu: kto z linku, kiedy ostatnio w aplikacji, który uczestnik.
 * Domyślnie podgląd; zmiany po „Edytuj” (wspólny tryb edycji).
 */
export default function PeoplePage(props: PageProps<"/trips/[id]/people">) {
  return (
    <Shell>
      <Suspense fallback={<Loading />}>
        <People params={props.params} />
      </Suspense>
    </Shell>
  );
}

const section = "card flex flex-col gap-3 p-4";
const heading = "card-title";

async function People({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const wantsEdit = await editMode();
  const { supabase } = await requireUser(`/trips/${id}/people`);
  const [trip, members, travelers, share, places, vehicles, taskTitles, idNumbers] = await Promise.all([
    supabase.from("my_trips").select("title, role, start_date, end_date, primary_tz").eq("id", id).maybeSingle(),
    supabase.from("trip_members").select("user_id, role, can_add_expenses, profiles(display_name)").eq("trip_id", id).order("created_at"),
    supabase.from("travelers").select("id, name, nickname, birth_year, household, guardian_id, is_driver, tentative, from_date, to_date, notes, start_place_id, end_place_id, passport_until, id_card_until, ekuz_until").eq("trip_id", id).is("deleted_at", null).order("sort_key"),
    supabase.from("public_shares").select("enabled, hide").eq("trip_id", id).maybeSingle(),
    supabase.from("places").select("id, ref, name").eq("trip_id", id).is("deleted_at", null).order("name"),
    supabase.from("vehicles").select("id, label, driver_traveler_id, seats, passenger_ids, notes").eq("trip_id", id).is("deleted_at", null).order("sort_key"),
    supabase.from("tasks").select("title").eq("trip_id", id).is("deleted_at", null),
    // Numery dokumentów: RLS daje organizatorowi i edytorowi wszystkie, a uczestnikowi tylko jego i jego dzieci.
    supabase.from("traveler_id_numbers").select("id, passport_no, id_card_no, ekuz_no").eq("trip_id", id).is("deleted_at", null),
  ]);
  if (trip.data === null) notFound();
  const role = trip.data.role!;
  const canEdit = role === "owner" || role === "editor";
  const editing = canEdit && wantsEdit;
  const title = trip.data.title!;
  // Statystyki dostępu i linki zaproszeń — tylko organizator (RPC sprawdza to samo).
  const [stats, invites, known] =
    role === "owner"
      ? await Promise.all([
          supabase.rpc("trip_member_stats", { p_trip: id }),
          supabase.from("trip_invites").select("id, role, created_at, expires_at, used_count, max_uses, revoked_at, traveler_id").eq("trip_id", id).order("created_at"),
          // Osoby z moich innych wyjazdów — do dodania bez zaproszenia (tylko po „Edytuj”).
          editing ? supabase.rpc("known_accounts", { p_trip: id }) : Promise.resolve(null),
        ])
      : [null, null, null];
  // Uczestnicy bez przypisanego konta — do wyboru przy dodaniu znanej osoby.
  const linked = new Set(((stats?.data ?? []) as unknown as MemberStat[]).flatMap((member) => member.travelers));
  const unlinked = (travelers.data ?? []).filter((each) => !linked.has(each.id)).map((each) => ({ id: each.id, name: each.name }));
  const numbersOf = new Map((idNumbers.data ?? []).map((row) => [row.id, row]));
  const people = travelers.data?.map((person) => {
    const numbers = numbersOf.get(person.id);
    return { ...person, passport_no: numbers?.passport_no ?? null, id_card_no: numbers?.id_card_no ?? null, ekuz_no: numbers?.ekuz_no ?? null };
  });
  const now = new Date().getTime();
  const today = instantToZoned(now, trip.data.primary_tz!).date;

  return (
    <>
      <PageHeader back={{ href: `/trips/${id}`, label: title }} title="Uczestnicy i dostęp" actions={canEdit && <EditToggle editing={editing} />} />

      <section className={section}>
        <h2 className={heading}>Uczestnicy</h2>
        {travelers.error || places.error || idNumbers.error ? (
          // Bez formularza dodawania: pusta lista wyglądałaby jak utrata danych i zachęcała do wpisywania osób od nowa.
          <p role="alert" className="text-sm msg-error">
            Nie udało się wczytać uczestników. To błąd odczytu, nie usunięcie danych: nie dodawaj ich od nowa, odśwież stronę za chwilę. ({(travelers.error ?? places.error ?? idNumbers.error)!.message})
          </p>
        ) : (
          <TravelerList tripId={id} trip={{ start: trip.data.start_date!, end: trip.data.end_date! }} people={people!} places={places.data.map((place) => ({ id: place.id, name: place.name, ref: place.ref ?? `id-${place.id}` }))} canEdit={editing} today={today} />
        )}
      </section>

      {canEdit && (
        <section className={section}>
          <h2 className={heading}>Formalności</h2>
          <p className="text-xs text-zinc-500">Zaznaczone trafią do zadań wyjazdu z terminem przed wyjazdem i linkiem do usługi na gov.pl. Ważność i numery dokumentów wpisuje się przy osobie.</p>
          <Formalities tripId={id} present={FORMALITIES.filter((formality) => (taskTitles.data ?? []).some((task) => task.title === formality.title)).map((formality) => formality.key)} drivers={(travelers.data ?? []).some((person) => person.is_driver === true)} />
        </section>
      )}

      {travelers.data && places.data && (
        <section className={section}>
          <h2 className={heading}>Podział na auta</h2>
          {vehicles.error ? (
            <p role="alert" className="text-sm msg-error">
              Nie udało się wczytać aut. ({vehicles.error.message})
            </p>
          ) : (
            <CarSplit tripId={id} people={travelers.data} cars={vehicles.data.map(carFromRow)} places={places.data} canEdit={editing} />
          )}
        </section>
      )}

      <section className={section}>
        <h2 className={heading}>Kto ma dostęp</h2>
        {stats?.data ? (
          <MemberStats
            tripId={id}
            trip={{ title, dates: tripDates(trip.data.start_date!, trip.data.end_date!) }}
            members={stats.data as unknown as MemberStat[]}
            invites={(invites?.data ?? []) as InviteStat[]}
            travelers={(travelers.data ?? []).map((each) => ({ id: each.id, name: each.name }))}
            editing={editing}
            now={now}
          />
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {(members.data ?? []).map((member) => (
              <li key={member.user_id}>
                {member.profiles?.display_name ?? "?"} <span className="text-zinc-500">· {MEMBER_ROLE[member.role]}</span>
              </li>
            ))}
          </ul>
        )}
        {role === "owner" && editing && known?.data && <KnownAccounts tripId={id} accounts={known.data as unknown as KnownAccount[]} travelers={unlinked} canMail={mailConfigured()} />}
        {role === "owner" && editing && <InviteForm tripId={id} />}
        {role === "owner" && !editing && <p className="text-xs text-zinc-500">Zaproszenie linkiem — po „Edytuj”.</p>}
      </section>

      {role === "owner" && (
        <section className={section}>
          <h2 className={heading}>Publiczny link (tylko podgląd)</h2>
          {editing ? (
            <PublicShare tripId={id} enabled={share.data?.enabled === true} hide={(share.data?.hide as { costs?: boolean; names?: boolean; lodgingAddress?: boolean } | null) ?? null} />
          ) : (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{share.data?.enabled ? "Włączony — plan dnia i mapa pod linkiem, bez logowania." : "Wyłączony."} Zmiana po „Edytuj”.</p>
          )}
        </section>
      )}

      <section className={section}>
        <RemoveTripForm tripId={id} title={title} owner={role === "owner"} />
      </section>
    </>
  );
}
