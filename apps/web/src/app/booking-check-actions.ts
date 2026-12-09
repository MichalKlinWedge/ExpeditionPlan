"use server";

import { bookingCheckTargets, instantToZoned, plural, StoredBookingCheck } from "@expeditionplan/core";
import type { Json } from "@expeditionplan/db";
import { applyBookingSuggestion, type BookingPage, checkBookings, lookupFlights, pendingBookingSuggestions, venueSiteProblem } from "@expeditionplan/planner";
import { dbErrorMessage, uuidv7 } from "@expeditionplan/sync";
import { refresh } from "next/cache";

import type { FormState } from "@/app/actions";
import { aiAccessError, geminiClient } from "@/lib/ai";
import { loadForPatch, savePatchedPlan } from "@/lib/patch-save";
import { fetchPageText, VenueSiteError } from "@/lib/venue-site";

/**
 * „Sprawdź rezerwacje” na stronie dostrajania (`planner/src/booking-check.ts`): loty z AeroDataBox, strony wydarzeń
 * (jak strony lokali, docs/USLUGI.md §13), wklejona wiadomość → AI → propozycje zmian w planie. Zapis w `ai_runs`
 * (stage `booking_check`, `StoredBookingCheck`); nowe sprawdzenie zastępuje poprzednie. Plan zmienia dopiero „Zastosuj”.
 */

const DENIED = "Sprawdzać rezerwacje z AI może organizator albo edytor.";
const STAGE = "booking_check";
const load = (tripId: string) => loadForPatch(tripId, `/trips/${tripId}/tune`, DENIED);

export async function runBookingCheck(tripId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const pasted = String(form.get("pasted") ?? "").slice(0, 6000);
  const loaded = await load(tripId);
  if ("error" in loaded) return { error: loaded.error };
  const denied = await aiAccessError();
  if (denied) return { error: denied };
  const gemini = geminiClient();
  if (gemini === null) return { error: "Serwer nie ma klucza GEMINI_API_KEY." };

  const { doc } = loaded;
  const today = instantToZoned(Date.now(), doc.trip.primaryTz).date;
  const targets = bookingCheckTargets(doc, today, (url) => venueSiteProblem(url) === null);
  if (targets.flights.length === 0 && targets.pages.length === 0 && pasted.trim() === "") {
    return { error: "Nie ma czego sprawdzić: lot potrzebuje numeru i daty, wydarzenie linku do swojej strony. Możesz też wkleić wiadomość o zmianie." };
  }

  const started = Date.now();
  const key = process.env.AERODATABOX_API_KEY ?? "";
  const skipped = [...targets.skipped];
  let flightTargets = targets.flights;
  if (key === "" && flightTargets.length > 0) {
    skipped.push(...flightTargets.map((each) => ({ bookingRef: each.bookingRef, reason: "serwer nie ma klucza AERODATABOX_API_KEY — lot sprawdzę tylko z wklejonej wiadomości" })));
    flightTargets = [];
  }
  // Loty po kolei (limit usługi 1/s), strony równolegle — każda na innym serwerze.
  const [flights, pages] = await Promise.all([
    key === "" ? Promise.resolve([]) : lookupFlights(doc, flightTargets, { key, ...(process.env.AERODATABOX_API_URL ? { url: process.env.AERODATABOX_API_URL } : {}) }),
    Promise.all(
      targets.pages.map(async (page): Promise<BookingPage> => {
        try {
          return { ...page, text: await fetchPageText(page.url) };
        } catch (e) {
          return { ...page, problem: e instanceof VenueSiteError ? e.message : "Nie udało się pobrać strony." };
        }
      }),
    ),
  ]);

  const usage = { inputTokens: 0, outputTokens: 0 };
  let stored: StoredBookingCheck;
  try {
    stored = await checkBookings(doc, loaded.locked, { flights, pages, skipped, pasted, today }, {
      client: gemini.client,
      onUsage: (each) => {
        usage.inputTokens += each.inputTokens;
        usage.outputTokens += each.outputTokens;
      },
    });
  } catch (e) {
    return { error: `AI nie sprawdziło rezerwacji: ${e instanceof Error ? e.message : String(e)}` };
  }
  // Poprzednie sprawdzenie się zamyka: „accepted”, gdy coś z niego zastosowano.
  const { data: previous } = await loaded.supabase.from("ai_runs").select("id, output").eq("trip_id", tripId).eq("stage", STAGE).eq("status", "ok");
  for (const row of previous ?? []) {
    const old = StoredBookingCheck.safeParse(row.output);
    await loaded.supabase.from("ai_runs").update({ status: old.success && old.data.applied.length > 0 ? "accepted" : "rejected" }).eq("id", row.id);
  }
  const { error } = await loaded.supabase.from("ai_runs").insert({
    id: uuidv7(),
    trip_id: tripId,
    stage: STAGE,
    provider: "GEMINI",
    model: gemini.model,
    // Wklejona wiadomość może mieć dane osobowe: zapisuje się tylko to, że była.
    input: { today, pasted: pasted.trim() !== "" } as Json,
    output: stored as unknown as Json,
    status: "ok",
    tokens_in: usage.inputTokens,
    tokens_out: usage.outputTokens,
    duration_ms: Date.now() - started,
  });
  if (error) return { error: dbErrorMessage(error) };
  refresh();
  const changed = stored.check.bookings.filter((each) => each.state === "changed" || each.state === "cancelled").length;
  const count = stored.check.suggestions.length;
  return {
    ok:
      changed === 0
        ? `Sprawdzono: ${plural(stored.check.bookings.length, ["rezerwacja", "rezerwacje", "rezerwacji"])}, bez zmian.`
        : `Zmiany: ${plural(changed, ["rezerwacja", "rezerwacje", "rezerwacji"])}${count > 0 ? `; ${plural(count, ["propozycja", "propozycje", "propozycji"])} zmian w planie` : ""}.`,
  };
}

type Loaded = Extract<Awaited<ReturnType<typeof load>>, { supabase: unknown }>;

async function storedRun(supabase: Loaded["supabase"], tripId: string, runId: string) {
  const { data: run } = await supabase.from("ai_runs").select("output, status").eq("id", runId).eq("trip_id", tripId).eq("stage", STAGE).maybeSingle();
  if (run?.status !== "ok") return { error: "To sprawdzenie jest już nieaktualne — odśwież stronę." } as const;
  const stored = StoredBookingCheck.safeParse(run.output);
  if (!stored.success) return { error: "Sprawdzenie jest uszkodzone — sprawdź rezerwacje od nowa." } as const;
  return { stored: stored.data } as const;
}

/** Decyzje w zapisie; sprawdzenie zostaje `ok` (widoczne ze stanem rezerwacji) aż do następnego. */
async function markRun(supabase: Loaded["supabase"], runId: string, stored: StoredBookingCheck) {
  const { error } = await supabase.from("ai_runs").update({ output: stored as unknown as Json }).eq("id", runId);
  return error ? dbErrorMessage(error) : null;
}

/** „Zastosuj”: nowy rozkład w rezerwacji i łatka na świeżym planie, jeden zapis. */
export async function applyBookingCheck(tripId: string, runId: string, id: string): Promise<FormState> {
  const loaded = await load(tripId);
  if ("error" in loaded) return { error: loaded.error };
  const run = await storedRun(loaded.supabase, tripId, runId);
  if ("error" in run) return { error: run.error };
  const suggestion = pendingBookingSuggestions(run.stored).find((each) => each.id === id);
  if (suggestion === undefined) return { error: "Ta propozycja jest już rozstrzygnięta." };
  const result = applyBookingSuggestion(loaded.doc, loaded.locked, suggestion, uuidv7);
  const done = result.results.filter((each) => each.ok).length;
  if (done === 0) return { error: "Tej zmiany nie da się już zastosować." };
  const saved = await savePatchedPlan(loaded.supabase, tripId, loaded, result.doc);
  if ("error" in saved) return saved;
  const error = await markRun(loaded.supabase, runId, { ...run.stored, applied: [...run.stored.applied, id] });
  if (error) return { error };
  refresh();
  const skipped = result.results.length - done;
  return { ok: `Zastosowano ${plural(done, ["zmianę", "zmiany", "zmian"])}${skipped > 0 ? `, pominięto ${skipped}` : ""}.` };
}

/** „Odrzuć”: propozycja znika, plan bez zmian. */
export async function dismissBookingCheck(tripId: string, runId: string, id: string): Promise<FormState> {
  const loaded = await load(tripId);
  if ("error" in loaded) return { error: loaded.error };
  const run = await storedRun(loaded.supabase, tripId, runId);
  if ("error" in run) return { error: run.error };
  const error = await markRun(loaded.supabase, runId, { ...run.stored, dismissed: [...new Set([...run.stored.dismissed, id])] });
  if (error) return { error };
  refresh();
  return { ok: "Odrzucono propozycję." };
}
