import type { Metadata } from "next";
import { dayChip, PlanPatch, scheduleDay, SLACK_LABEL, StoredAudit, StoredBookingCheck, type TripDocument } from "@expeditionplan/core";
import { applyBookingSuggestion, applyPatch, pendingBookingSuggestions } from "@expeditionplan/planner";
import { dbLoadError, lockedRefs, type PullPayload, stateFromPayload, uuidv7 } from "@expeditionplan/sync";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { BookingCheck } from "@/components/booking-check";
import { Loading, Shell } from "@/components/shell";
import { PageHeader } from "@/components/page-header";
import { type Preview, TuneChat } from "@/components/tune-chat";
import { TripAudit } from "@/components/trip-audit";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Dostrajanie z AI — Expedition Planner" };

/**
 * Dostrajanie planu z AI (etap 3): rozmowa i najnowsza propozycja łatki. Podgląd liczy się od nowa
 * na aktualnym planie — gdyby ktoś w międzyczasie coś zmienił, widać to od razu (✓/✗).
 */

// „Zaproponuj zmiany” i „Zastosuj” (akcje serwera na tej stronie): AI i ugruntowanie, zwykle 10–40 s.
export const maxDuration = 120;

export default function TunePage(props: PageProps<"/trips/[id]/tune">) {
  return (
    <Shell>
      <Suspense fallback={<Loading />}>
        <Tune params={props.params} />
      </Suspense>
    </Shell>
  );
}


/** „koniec 19:30 · mały zapas” dla dnia; `—`, gdy silnik nie umie go policzyć. */
function daySummary(doc: TripDocument, dayRef: string): string {
  try {
    const schedule = scheduleDay(doc, dayRef);
    const last = schedule.items.at(-1);
    return [last ? `koniec ${last.endLocal}` : "bez punktów", schedule.slack ? SLACK_LABEL[schedule.slack] : null].filter(Boolean).join(" · ");
  } catch {
    return "—";
  }
}

async function Tune({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase } = await requireUser(`/trips/${id}/tune`);
  const [{ data, error }, membership, messages, runRow, auditRow, checkRow] = await Promise.all([
    supabase.rpc("pull_changes", { p_trip: id, p_since: 0 }),
    supabase.from("my_trips").select("role").eq("id", id).maybeSingle(),
    supabase.from("ai_messages").select("role, content").eq("trip_id", id).order("created_at", { ascending: false }).limit(20),
    supabase.from("ai_runs").select("id, output").eq("trip_id", id).eq("stage", "tune").eq("status", "ok").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("ai_runs").select("id, output, created_at").eq("trip_id", id).eq("stage", "audit").eq("status", "ok").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("ai_runs").select("id, output, created_at").eq("trip_id", id).eq("stage", "booking_check").eq("status", "ok").order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (error) return <p className="text-sm msg-error">{dbLoadError(error)}</p>;
  if (data === null) notFound();
  const canEdit = membership.data?.role === "owner" || membership.data?.role === "editor";
  const payload = data as PullPayload;
  const doc = stateFromPayload(payload).doc;
  if (!canEdit) return <p className="text-sm text-zinc-500">Dostrajać plan z AI może organizator albo edytor.</p>;

  let preview: Preview | null = null;
  const patch = PlanPatch.safeParse((runRow.data?.output as { patch?: unknown } | null)?.patch);
  if (runRow.data && patch.success) {
    const locked = lockedRefs(payload.tables);
    const applied = applyPatch(doc, patch.data, locked, uuidv7);
    // Dni, których dotyczy łatka: gdzie punkt był albo gdzie jest po zmianie.
    const touched = new Set<string>();
    for (const item of applied.doc.items) {
      const before = doc.items.find((each) => each.ref === item.ref);
      if (before === undefined || JSON.stringify(before) !== JSON.stringify(item)) {
        if (item.dayRef) touched.add(item.dayRef);
        if (before?.dayRef) touched.add(before.dayRef);
      }
    }
    for (const item of doc.items) if (item.dayRef && !applied.doc.items.some((each) => each.ref === item.ref)) touched.add(item.dayRef);
    preview = {
      runId: runRow.data.id,
      results: applied.results.map(({ ok, text }) => ({ ok, text })),
      days: doc.days.filter((day) => touched.has(day.ref)).map((day) => ({ date: day.date, before: daySummary(doc, day.ref), after: daySummary(applied.doc, day.ref) })),
    };
  }

  const audit = StoredAudit.safeParse(auditRow.data?.output);
  const auditRun = auditRow.data && audit.success ? { id: auditRow.data.id, createdAt: auditRow.data.created_at, stored: audit.data } : null;
  // Sprawdzenie rezerwacji: podgląd każdej otwartej propozycji liczony od nowa na obecnym planie.
  const check = StoredBookingCheck.safeParse(checkRow.data?.output);
  const checkRun = checkRow.data && check.success ? { id: checkRow.data.id, createdAt: checkRow.data.created_at, stored: check.data } : null;
  const checkPreviews =
    checkRun === null
      ? {}
      : Object.fromEntries(pendingBookingSuggestions(checkRun.stored).map((each) => [each.id, applyBookingSuggestion(doc, lockedRefs(payload.tables), each, uuidv7).results]));
  const names = {
    days: Object.fromEntries(doc.days.map((day, index) => [day.ref, `Dzień ${index + 1} · ${dayChip(day.date)}`])),
    items: Object.fromEntries(doc.items.map((item) => [item.ref, item.title])),
    bookings: Object.fromEntries(doc.bookings.map((booking) => [booking.ref, booking.title])),
  };

  return (
    <>
      <PageHeader
        back={{ href: `/trips/${id}`, label: doc.trip.title }}
        title="Dostrajanie z AI"
        intro={<>Napisz, co zmienić. AI proponuje łatkę — konkretne operacje na punktach — a do planu trafia dopiero po „Zastosuj”. Punkty zmienione ręcznie zostają nietknięte.</>}
      />
      <TripAudit tripId={id} run={auditRun} names={names} />
      <BookingCheck tripId={id} run={checkRun} bookings={names.bookings} previews={checkPreviews} />
      <TuneChat tripId={id} turns={(messages.data ?? []).reverse()} preview={preview} />
      <p>
        <Link href={`/trips/${id}/plan`} className="btn-secondary btn-sm">
          Plan dzień po dniu
        </Link>
      </p>
    </>
  );
}
