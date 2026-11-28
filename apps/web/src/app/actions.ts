"use server";

import { ageOn, carRouteFromItem, Currency, DRAFT_PREFIX, formatMinutes, IsoDate, normalizeIdNumber, parseCoordinates, PLANNING, plannerMemory, type PlannerPlaceMemory, pluralForm, POSTPONED, TimeZone, travelerDates, TripBrief, TripDocument } from "@expeditionplan/core";
import type { Json } from "@expeditionplan/db";
import { geoapifyLookup, googleLinkVias, groundPlaces, locateLegEnds, planTrip, routeLegs, withCoordinates } from "@expeditionplan/planner";
import { COLLECTIONS, dbErrorMessage, importTrip, lockedRefs, type PullPayload, refIndex, rowForUpdate, saveElements, saveMergeEdit, stateFromPayload, uuidv7 } from "@expeditionplan/sync";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { aiAccessError, plannerDeps, routeLookup } from "@/lib/ai";
import { countriesFor } from "@/lib/countries";
import { NO_CREATE, requireUser } from "@/lib/auth";
import { loadPlacesAcross } from "@/lib/places-across";
import { SAMPLE_PLANS } from "@/lib/sample-plans";

/**
 * Akcje serwera MVP-1. Każda sprawdza zalogowanie sama (akcje omijają matcher proxy), a o prawie
 * do zapisu decyduje RLS — błąd z bazy wraca do formularza jako komunikat.
 */

export type FormState = { error?: string; ok?: string; token?: string };

export async function signOut() {
  const { supabase } = await requireUser();
  await supabase.auth.signOut();
  redirect("/login");
}

const NewTrip = z
  .object({
    title: z.string().trim().min(1, "Podaj nazwę wyjazdu."),
    startDate: IsoDate,
    endDate: IsoDate,
    primaryTz: TimeZone,
    baseCurrency: Currency,
    postponed: z.literal("on").optional(),
  })
  .refine((trip) => trip.endDate >= trip.startDate, { message: "Koniec przed początkiem.", path: ["endDate"] });

export async function createTrip(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = NewTrip.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { supabase, canCreateTrips } = await requireUser("/trips/new");
  if (!canCreateTrips) return { error: NO_CREATE };
  const id = uuidv7();
  const { error } = await supabase.from("trips").insert({
    id,
    title: parsed.data.title,
    start_date: parsed.data.startDate,
    end_date: parsed.data.endDate,
    primary_tz: parsed.data.primaryTz,
    base_currency: parsed.data.baseCurrency,
    ...(parsed.data.postponed ? { status: POSTPONED } : {}),
  });
  if (error) return { error: dbErrorMessage(error) };
  redirect(`/trips/${id}`);
}

/** Odłożenie wyjazdu i powrót do planów. O prawie decyduje RLS: UPDATE bez uprawnień zmienia 0 wierszy. */
export async function setTripPostponed(tripId: string, postponed: boolean): Promise<FormState> {
  const { supabase } = await requireUser(`/trips/${tripId}`);
  const { data, error } = await supabase.from("trips").update({ status: postponed ? POSTPONED : PLANNING }).eq("id", tripId).select("id");
  if (error) return { error: dbErrorMessage(error) };
  if (data.length === 0) return { error: "Brak uprawnień do tej zmiany." };
  refresh();
  return { ok: postponed ? "Wyjazd odłożony." : "Wyjazd wrócił do planów." };
}

/** Najdłuższa nazwa wyjazdu. */
const TITLE_MAX = 120;

/**
 * Nowa nazwa wyjazdu (organizator, edytor; RLS). Szkic AI zostaje szkicem: `name` to część po
 * „Szkic AI: ”. Szkice łączą się z planem po nazwie, więc zmiana nazwy planu zmienia też nazwy
 * jego szkiców, które wolno mi edytować.
 */
export async function renameTrip(tripId: string, name: string): Promise<FormState> {
  const clean = name.trim().replace(/s+/g, " ");
  if (clean === "") return { error: "Podaj nazwę wyjazdu." };
  if (clean.length > TITLE_MAX) return { error: `Nazwa do ${TITLE_MAX} znaków.` };
  if (clean.startsWith(DRAFT_PREFIX)) return { error: `Nazwa nie może zaczynać się od „${DRAFT_PREFIX.trim()}”: tak oznaczone są szkice AI.` };
  const { supabase } = await requireUser(`/trips/${tripId}`);
  const trip = await supabase.from("my_trips").select("title, role").eq("id", tripId).maybeSingle();
  if (trip.error) return { error: dbErrorMessage(trip.error) };
  if (trip.data === null) return { error: "Nie ma takiego wyjazdu." };
  const old = trip.data.title ?? "";
  const draft = old.startsWith(DRAFT_PREFIX);
  const title = draft ? `${DRAFT_PREFIX}${clean}` : clean;
  if (title === old) return { ok: "Bez zmian." };
  const { data, error } = await supabase.from("trips").update({ title }).eq("id", tripId).select("id");
  if (error) return { error: dbErrorMessage(error) };
  if (data.length === 0) return { error: "Brak uprawnień do tej zmiany." };
  let drafts = 0;
  if (!draft) {
    const mine = await supabase.from("my_trips").select("id").eq("title", `${DRAFT_PREFIX}${old}`).in("role", ["owner", "editor"]);
    if (mine.error) return { error: dbErrorMessage(mine.error) };
    const ids = mine.data.map((each) => each.id).filter((id): id is string => id !== null);
    if (ids.length > 0) {
      const renamed = await supabase.from("trips").update({ title: `${DRAFT_PREFIX}${title}` }).in("id", ids).select("id");
      if (renamed.error) return { error: dbErrorMessage(renamed.error) };
      drafts = renamed.data.length;
    }
  }
  refresh();
  return { ok: drafts > 0 ? `Zapisano. Szkice AI tego planu też mają nową nazwę (${drafts}).` : "Zapisano." };
}

const NewTraveler = z.object({
  name: z.string().trim().min(1, "Podaj imię."),
  nickname: z.string().trim().optional(),
  birthYear: z.preprocess((value) => (value === "" ? undefined : Number(value)), z.number({ message: "Rok urodzenia to liczba, np. 2015." }).int("Rok urodzenia to liczba, np. 2015.").min(1900, "Podaj rok urodzenia, np. 2015.").max(new Date().getFullYear(), "Rok urodzenia nie może być w przyszłości.").optional()),
  household: z.string().trim().optional(),
  guardianId: z.string().uuid().or(z.literal("")).optional(),
  isDriver: z.literal("on").optional(),
  tentative: z.literal("on").optional(),
  fromDate: IsoDate.or(z.literal("")).optional(),
  toDate: IsoDate.or(z.literal("")).optional(),
  notes: z.string().trim().max(2000, "Uwagi są za długie.").optional(),
  passportUntil: IsoDate.or(z.literal("")).optional(),
  idCardUntil: IsoDate.or(z.literal("")).optional(),
  ekuzUntil: IsoDate.or(z.literal("")).optional(),
  passportNo: z.string().optional(),
  idCardNo: z.string().optional(),
  ekuzNo: z.string().optional(),
  startPlace: z.string().trim().max(200, "Nazwa miejsca jest za długa.").optional(),
  endPlace: z.string().trim().max(200, "Nazwa miejsca jest za długa.").optional(),
});

/**
 * Start i koniec uczestnika: nazwa z listy miejsc wyjazdu albo nowa. Nowe miejsce nie ma współrzędnych,
 * uzupełnia się je na stronie „Miejsca”. Puste pole czyści wybór.
 */
async function transportFields(supabase: Awaited<ReturnType<typeof requireUser>>["supabase"], tripId: string, data: z.infer<typeof NewTraveler>) {
  const wanted = [data.startPlace ?? "", data.endPlace ?? ""];
  if (wanted.every((name) => name === "")) return { row: { start_place_id: null, end_place_id: null } };
  const { data: places, error } = await supabase.from("places").select("id, name").eq("trip_id", tripId).is("deleted_at", null).order("name");
  if (error) return { error: dbErrorMessage(error) };
  const known = new Map(places.map((place) => [place.name.toLowerCase(), place.id]));
  const idFor = async (name: string): Promise<string | null | { error: string }> => {
    if (name === "") return null;
    const found = known.get(name.toLowerCase());
    if (found !== undefined) return found;
    const id = uuidv7();
    const { error: failed } = await supabase.from("places").insert({ id, trip_id: tripId, name, provider: "unknown", sort_key: `z${Date.now().toString(36)}` });
    if (failed) return { error: dbErrorMessage(failed) };
    known.set(name.toLowerCase(), id);
    return id;
  };
  const start = await idFor(wanted[0]!);
  if (start !== null && typeof start !== "string") return { error: start.error };
  const end = await idFor(wanted[1]!);
  if (end !== null && typeof end !== "string") return { error: end.error };
  return { row: { start_place_id: start, end_place_id: end } };
}

/** Pola „waha się”, zakres dat i uwagi; zakres sprawdzony względem terminu wyjazdu. */
async function presenceFields(supabase: Awaited<ReturnType<typeof requireUser>>["supabase"], tripId: string, data: z.infer<typeof NewTraveler>) {
  const { data: trip, error } = await supabase.from("my_trips").select("start_date, end_date").eq("id", tripId).maybeSingle();
  if (error) return { error: dbErrorMessage(error) };
  if (trip === null) return { error: "Nie znaleziono wyjazdu." };
  const dates = travelerDates(data.fromDate, data.toDate, { startDate: trip.start_date!, endDate: trip.end_date! });
  if ("error" in dates) return { error: dates.error };
  return {
    row: { tentative: data.tentative === "on", from_date: dates.fromDate, to_date: dates.toDate, notes: data.notes || null, passport_until: data.passportUntil || null, id_card_until: data.idCardUntil || null, ekuz_until: data.ekuzUntil || null },
  };
}

/** Numery dokumentów z formularza, uporządkowane (`normalizeIdNumber`). */
function idNumberFields(data: z.infer<typeof NewTraveler>) {
  const row: { passport_no: string | null; id_card_no: string | null; ekuz_no: string | null } = { passport_no: null, id_card_no: null, ekuz_no: null };
  for (const [key, column] of [["passportNo", "passport_no"], ["idCardNo", "id_card_no"], ["ekuzNo", "ekuz_no"]] as const) {
    const value = normalizeIdNumber(data[key]);
    if (value !== null && typeof value !== "string") return { error: value.error };
    row[column] = value;
  }
  return { row };
}

/**
 * Numery dokumentów osoby — osobny wiersz `traveler_id_numbers` (id = uczestnik), widoczny tylko dla
 * organizatora, edytora i samej osoby. Bez numerów i bez dawnego wiersza nic się nie zapisuje.
 */
async function saveIdNumbers(supabase: Awaited<ReturnType<typeof requireUser>>["supabase"], tripId: string, travelerId: string, row: { passport_no: string | null; id_card_no: string | null; ekuz_no: string | null }) {
  if (Object.values(row).every((value) => value === null)) {
    const { data, error } = await supabase.from("traveler_id_numbers").select("id").eq("id", travelerId).maybeSingle();
    if (error) return dbErrorMessage(error);
    if (data === null) return null;
  }
  const { error } = await supabase.from("traveler_id_numbers").upsert({ id: travelerId, trip_id: tripId, ...row });
  return error ? dbErrorMessage(error) : null;
}

export async function addTraveler(tripId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const parsed = NewTraveler.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { supabase } = await requireUser(`/trips/${tripId}`);
  const presence = await presenceFields(supabase, tripId, parsed.data);
  if (presence.error !== undefined) return { error: presence.error };
  const transport = await transportFields(supabase, tripId, parsed.data);
  if (transport.error !== undefined) return { error: transport.error };
  const numbers = idNumberFields(parsed.data);
  if (numbers.error !== undefined) return { error: numbers.error };
  const { count } = await supabase.from("travelers").select("id", { count: "exact", head: true }).eq("trip_id", tripId);
  const travelerId = uuidv7();
  const { error } = await supabase.from("travelers").insert({
    id: travelerId,
    trip_id: tripId,
    name: parsed.data.name,
    nickname: parsed.data.nickname || null,
    birth_year: parsed.data.birthYear ?? null,
    household: parsed.data.household || null,
    guardian_id: parsed.data.guardianId || null,
    is_driver: parsed.data.isDriver === "on",
    ...presence.row,
    ...transport.row,
    // Na koniec listy; klucz porównywany jak tekst, tak jak w imporcie dokumentu.
    sort_key: String(count ?? 0).padStart(5, "0"),
  });
  if (error) return { error: dbErrorMessage(error) };
  const failed = await saveIdNumbers(supabase, tripId, travelerId, numbers.row);
  if (failed !== null) return { error: `Dodano uczestnika, ale bez numerów dokumentów: ${failed}` };
  refresh();
  return { ok: `Dodano: ${parsed.data.name}` };
}

/** Zmiana danych uczestnika (imię, rok urodzenia, rodzina, opiekun, kierowca, wahanie, daty, uwagi, start i koniec, dokumenty). O prawie decyduje RLS. */
export async function updateTraveler(tripId: string, travelerId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const parsed = NewTraveler.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  if (parsed.data.guardianId === travelerId) return { error: "Uczestnik nie może być swoim opiekunem." };
  const { supabase } = await requireUser(`/trips/${tripId}`);
  const presence = await presenceFields(supabase, tripId, parsed.data);
  if (presence.error !== undefined) return { error: presence.error };
  const transport = await transportFields(supabase, tripId, parsed.data);
  if (transport.error !== undefined) return { error: transport.error };
  const numbers = idNumberFields(parsed.data);
  if (numbers.error !== undefined) return { error: numbers.error };
  const { data, error } = await supabase
    .from("travelers")
    .update({
      name: parsed.data.name,
      nickname: parsed.data.nickname || null,
      birth_year: parsed.data.birthYear ?? null,
      household: parsed.data.household || null,
      guardian_id: parsed.data.guardianId || null,
      is_driver: parsed.data.isDriver === "on",
      ...presence.row,
      ...transport.row,
    })
    .eq("id", travelerId)
    .eq("trip_id", tripId)
    .select("id");
  if (error) return { error: dbErrorMessage(error) };
  // RLS odrzuca UPDATE bez błędu (0 wierszy) — widz nie edytuje.
  if (data.length === 0) return { error: "Brak uprawnień do tej zmiany." };
  const failed = await saveIdNumbers(supabase, tripId, travelerId, numbers.row);
  if (failed !== null) return { error: `Zapisano dane osoby, ale nie numery dokumentów: ${failed}` };
  refresh();
  return { ok: `Zapisano: ${parsed.data.name}` };
}

/**
 * Usunięcie uczestnika (miękkie, `deleted_at`). Zablokowane, gdy coś na niego wskazuje — inaczej
 * plan, wydatki czy pakowanie odwoływałyby się do nikogo. Komunikat mówi, co najpierw zmienić.
 */
export async function removeTraveler(tripId: string, travelerId: string): Promise<FormState> {
  const { supabase } = await requireUser(`/trips/${tripId}`);
  // Tabele po nazwie z listy — bez typów wygenerowanych dla każdej z osobna.
  const db = supabase as unknown as SupabaseClient;
  type Counted = PromiseLike<{ count: number | null; error: { message: string } | null }> & {
    eq(column: string, value: unknown): Counted;
    contains(column: string, value: unknown[]): Counted;
    or(filters: string): Counted;
    gt(column: string, value: number): Counted;
  };
  const count = async (table: string, filter: (query: Counted) => Counted) => {
    const query = db.from(table).select("id", { count: "exact", head: true }).eq("trip_id", tripId).is("deleted_at", null) as unknown as Counted;
    const { count: found, error } = await filter(query);
    if (error) throw new Error(dbErrorMessage(error));
    return found ?? 0;
  };
  const { data: person, error } = await supabase.from("travelers").select("name, user_id").eq("id", travelerId).eq("trip_id", tripId).maybeSingle();
  if (error) return { error: dbErrorMessage(error) };
  if (person === null) return { error: "Nie ma takiego uczestnika." };
  if (person.user_id !== null) return { error: `${person.name} jest połączony z kontem członka wyjazdu — tego uczestnika nie usuwamy.` };
  let uses: string[];
  try {
    const checks: [string, number][] = [
      ["opiekun innego uczestnika", await count("travelers", (q) => q.eq("guardian_id", travelerId))],
      ["punkty planu (uczestnicy punktu)", await count("items", (q) => q.contains("participant_ids", [travelerId]))],
      ["wydatki (płacący)", await count("expenses", (q) => q.eq("payer_traveler_id", travelerId))],
      ["podziały wydatków", await count("expense_splits", (q) => q.eq("traveler_id", travelerId))],
      ["pozycje budżetu dla wybranych osób", await count("budget_lines", (q) => q.contains("participant_ids", [travelerId]))],
      ["rozliczenia", await count("settlements", (q) => q.or(`from_traveler_id.eq.${travelerId},to_traveler_id.eq.${travelerId}`))],
      ["zadania", await count("tasks", (q) => q.contains("assignee_ids", [travelerId]))],
      ["lista pakowania", await count("packing_items", (q) => q.eq("assignee_traveler_id", travelerId))],
      ["odhaczenia pakowania", await count("packing_checks", (q) => q.eq("traveler_id", travelerId).eq("packed", true))],
      ["wspólny sprzęt, który bierze", await count("packing_carriers", (q) => q.eq("traveler_id", travelerId).gt("quantity", 0))],
      ["rezerwacje (płacący)", await count("bookings", (q) => q.eq("paid_by_traveler_id", travelerId))],
      ["auto (kierowca)", await count("vehicles", (q) => q.eq("driver_traveler_id", travelerId))],
      ["auto (pasażer)", await count("vehicles", (q) => q.contains("passenger_ids", [travelerId]))],
    ];
    uses = checks.filter(([, found]) => found > 0).map(([what, found]) => `${what}: ${found}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (uses.length > 0) return { error: `Nie usunięto „${person.name}” — jest powiązany z: ${uses.join(", ")}. Zmień to najpierw.` };
  const { data, error: removeError } = await supabase.from("travelers").update({ deleted_at: new Date().toISOString() }).eq("id", travelerId).select("id");
  if (removeError) return { error: dbErrorMessage(removeError) };
  if (data.length === 0) return { error: "Brak uprawnień do tej zmiany." };
  refresh();
  return { ok: `Usunięto: ${person.name}` };
}

export async function createInvite(tripId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const role = form.get("role") === "editor" ? "editor" : "viewer";
  const maxUses = Math.min(Math.max(Number(form.get("maxUses") ?? 1) || 1, 1), 50);
  const { supabase } = await requireUser(`/trips/${tripId}`);
  const { data, error } = await supabase.rpc("create_invite", { p_trip: tripId, p_role: role, p_days: 14, p_max_uses: maxUses });
  if (error) return { error: dbErrorMessage(error) };
  return { token: data };
}

/**
 * Brief wyjazdu z kreatora (SPECYFIKACJA M2). Daty i uczestnicy pochodzą z wyjazdu — kreator ich
 * nie dubluje — a całość przechodzi przez `TripBrief` z packages/core, ten sam, który dostanie AI.
 */
export async function saveBrief(tripId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser(`/trips/${tripId}/brief`);
  const denied = await aiAccessError();
  if (denied) return { error: denied };
  const [trip, travelers, existing] = await Promise.all([
    supabase.from("trips").select("title, start_date, end_date, home_tz, base_currency").eq("id", tripId).single(),
    supabase.from("travelers").select("name, nickname, birth_year, household, is_driver, notes").eq("trip_id", tripId).is("deleted_at", null).order("sort_key"),
    supabase.from("trip_brief").select("id").eq("trip_id", tripId).maybeSingle(),
  ]);
  if (trip.error) return { error: dbErrorMessage(trip.error) };
  let draft: Record<string, unknown>;
  try {
    draft = JSON.parse(String(form.get("brief") ?? "{}"));
  } catch {
    return { error: "Nie udało się odczytać formularza." };
  }
  const people = travelers.data ?? [];
  const parsed = TripBrief.safeParse({
    ...draft,
    title: trip.data.title,
    dates: { kind: "fixed", start: trip.data.start_date, end: trip.data.end_date },
    homeTz: trip.data.home_tz,
    travelers: people.map((person) => ({
      name: person.name,
      nickname: person.nickname ?? undefined,
      age: ageOn(person.birth_year ?? undefined, trip.data.start_date!),
      household: person.household ?? undefined,
      isDriver: person.is_driver ?? undefined,
      notes: person.notes ?? undefined,
    })),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    if (issue.path[0] === "travelers") return { error: "Dodaj najpierw uczestników wyjazdu (na stronie wyjazdu)." };
    if (issue.path[0] === "fixed" && typeof issue.path[1] === "number") {
      const field = FIXED_FIELDS[String(issue.path[2])] ?? String(issue.path[2] ?? "");
      return { error: `Już ustalone, pozycja ${issue.path[1] + 1}: ${issue.path[2] === "title" ? "wpisz, co to jest (pole „Co”)" : `popraw pole „${field}”`}.` };
    }
    return { error: `${BRIEF_FIELDS[String(issue.path[0])] ?? issue.path.join(".")}: ${issue.message}` };
  }
  const row = { trip_id: tripId, brief: parsed.data as unknown as NonNullable<Json> };
  const { error } = existing.data
    ? await supabase.from("trip_brief").update(row).eq("id", existing.data.id)
    : await supabase.from("trip_brief").insert({ id: uuidv7(), ...row });
  if (error) return { error: dbErrorMessage(error) };
  refresh();
  return { ok: "Zapisano brief wyjazdu." };
}

/** Nazwy pól elementu „Już ustalone” w komunikatach walidacji. */
const FIXED_FIELDS: Record<string, string> = { kind: "Rodzaj", title: "Co", startLocal: "Od", endLocal: "Do", startTz: "Strefa godzin", reference: "Numer rezerwacji / lotu", note: "Uwagi" };

/** Nazwy pól briefu w komunikatach walidacji. */
const BRIEF_FIELDS: Record<string, string> = {
  goal: "Cel wyjazdu",
  location: "Miejsce",
  profiles: "Charakter wyjazdu",
  transport: "Transport",
  budget: "Budżet",
  constraints: "Ograniczenia",
  fixed: "Już ustalone",
};

/** Pięć planów wzorcowych na moje konto; pomija te, które już mam (po tytule). */
export async function importSamples(): Promise<FormState> {
  const { supabase, canCreateTrips } = await requireUser("/");
  if (!canCreateTrips) return { error: NO_CREATE };
  const { data: mine, error } = await supabase.from("my_trips").select("title").eq("role", "owner");
  if (error) return { error: dbErrorMessage(error) };
  const titles = new Set(mine.map((trip) => trip.title));
  const added: string[] = [];
  for (const plan of SAMPLE_PLANS) {
    const doc = TripDocument.parse(plan);
    if (titles.has(doc.trip.title)) continue;
    try {
      await importTrip(supabase, doc);
      added.push(doc.trip.title);
    } catch (e) {
      return { error: `${doc.trip.title}: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  refresh();
  return { ok: added.length === 0 ? "Wszystkie przykładowe wyjazdy już są na liście." : `Dodano: ${added.join(", ")}.` };
}

/** Plik JSON z „Pobierz JSON” (albo inny `TripDocument`) jako NOWY wyjazd na moim koncie. */
export async function importTripFile(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, canCreateTrips } = await requireUser("/trips/new");
  if (!canCreateTrips) return { error: NO_CREATE };
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Wybierz plik JSON." };
  if (file.size > 1_000_000) return { error: "Plik jest za duży (najwyżej 1 MB — limit akcji serwera)." };
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    return { error: "To nie jest poprawny plik JSON." };
  }
  const parsed = TripDocument.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: `Plik nie jest planem wyjazdu: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim() };
  }
  let tripId: string;
  try {
    tripId = (await importTrip(supabase, parsed.data)).tripId;
  } catch (e) {
    return { error: `Nie zapisano: ${e instanceof Error ? e.message : String(e)}` };
  }
  redirect(`/trips/${tripId}`);
}

export async function acceptInvite(token: string): Promise<FormState> {
  const { supabase } = await requireUser(`/join/${token}`);
  const { data, error } = await supabase.rpc("accept_invite", { p_token: token });
  if (error) return { error: error.code === "P0002" ? "Zaproszenie wygasło, zostało wykorzystane albo jest nieprawidłowe." : dbErrorMessage(error) };
  redirect(`/trips/${data}`);
}

/**
 * Właściciel usuwa wyjazd (miękko — znika u wszystkich, także z telefonów), edytor i widz
 * z niego wychodzą. O roli decyduje baza (`delete_trip` / `leave_trip`), tu tylko wybór RPC.
 */
export async function removeTrip(tripId: string): Promise<FormState> {
  const { supabase } = await requireUser(`/trips/${tripId}`);
  const { data: trip } = await supabase.from("my_trips").select("role").eq("id", tripId).maybeSingle();
  if (trip === null) return { error: "Nie ma takiego wyjazdu albo nie masz do niego dostępu." };
  const { error } = await supabase.rpc(trip.role === "owner" ? "delete_trip" : "leave_trip", { p_trip: tripId });
  if (error) return { error: dbErrorMessage(error) };
  redirect("/");
}

/**
 * „Zaplanuj z AI” (MVP-2): brief tego wyjazdu → łańcuch z packages/planner (Gemini + Geoapify)
 * → NOWY wyjazd „Szkic AI: …” zapisany jedną transakcją (`import_trip`). AI daje szkic, nie
 * nadpisuje planu (SPECYFIKACJA §4) — porównanie i przenoszenie punktów robi człowiek.
 * Trwa zwykle 30–90 s; `maxDuration` ustawia strona briefu.
 */
export async function planWithAi(tripId: string): Promise<FormState & { tripId?: string }> {
  const { supabase } = await requireUser(`/trips/${tripId}/brief`);
  const denied = await aiAccessError();
  if (denied) return { error: denied };
  const [trip, brief] = await Promise.all([
    supabase.from("my_trips").select("title, role, primary_tz").eq("id", tripId).maybeSingle(),
    supabase.from("trip_brief").select("brief").eq("trip_id", tripId).maybeSingle(),
  ]);
  if (trip.error || brief.error) return { error: dbErrorMessage((trip.error ?? brief.error)!) };
  if (trip.data === null) return { error: "Nie ma takiego wyjazdu." };
  if (trip.data.role !== "owner" && trip.data.role !== "editor") return { error: "Planować z AI może organizator albo edytor." };
  if (brief.data === null) return { error: "Najpierw uzupełnij brief wyjazdu." };
  const parsed = TripBrief.safeParse(brief.data.brief);
  if (!parsed.success) return { error: `Brief nie przechodzi walidacji: ${parsed.error.issues[0]?.message ?? ""}` };

  const setup = plannerDeps();
  if ("missing" in setup) return { error: `Serwer nie ma kluczy: ${setup.missing.join(", ")}.` };

  // Pamięć miejsc z moich wcześniejszych wyjazdów (oceny, notatki, wizyty); jej błąd nie zatrzymuje planowania.
  let memory: PlannerPlaceMemory[] = [];
  try {
    const across = await loadPlacesAcross(supabase);
    memory = plannerMemory(across.places, across.memories, across.visited, tripId);
  } catch {
    memory = [];
  }

  const usage = { inputTokens: 0, outputTokens: 0 };
  const started = Date.now();
  let planned: Awaited<ReturnType<typeof planTrip>>;
  try {
    planned = await planTrip(parsed.data, {
      ...setup.deps,
      memory,
      primaryTz: trip.data.primary_tz ?? undefined,
      onUsage: (each) => {
        usage.inputTokens += each.inputTokens;
        usage.outputTokens += each.outputTokens;
      },
    });
  } catch (e) {
    return { error: `AI nie ułożyło planu: ${e instanceof Error ? e.message : String(e)}` };
  }

  const doc = TripDocument.parse({ ...planned.doc, trip: { ...planned.doc.trip, title: `Szkic AI: ${trip.data.title}` } });
  let newTripId: string;
  try {
    newTripId = (await importTrip(supabase, doc)).tripId;
  } catch (e) {
    return { error: `Nie zapisano szkicu: ${e instanceof Error ? e.message : String(e)}` };
  }
  // Ślad wywołania (audyt kosztów); jego brak nie unieważnia szkicu.
  await supabase.from("ai_runs").insert({
    id: uuidv7(),
    trip_id: newTripId,
    stage: "plan",
    provider: "GEMINI",
    model: setup.model,
    input: { sourceTripId: tripId, memoryPlaces: memory.length } as Json,
    status: "ok",
    tokens_in: usage.inputTokens,
    tokens_out: usage.outputTokens,
    duration_ms: Date.now() - started,
  });
  return { ok: `Szkic gotowy: ${doc.days.length} dni, ${doc.items.length} punktów.`, tripId: newTripId };
}

/**
 * „Przelicz przejazdy”: czasy i dystanse przejazdów autem, pieszo i rowerem z OpenRouteService
 * zamiast szacunków (z AI albo z dokumentu). Punkty zmienione ręcznie (`user_locked`) zostają.
 * Do 60 tras na raz, 1,6 s na trasę (limit ORS 40/min) — `maxDuration` ustawia strona planu.
 */
export async function routeTrip(tripId: string): Promise<FormState> {
  const { supabase } = await requireUser(`/trips/${tripId}/plan`);
  const denied = await aiAccessError();
  if (denied) return { error: denied };
  const route = routeLookup();
  if (route === null) return { error: "Serwer nie ma klucza OPENROUTESERVICE_API_KEY." };
  const [{ data, error }, membership] = await Promise.all([
    supabase.rpc("pull_changes", { p_trip: tripId, p_since: 0 }),
    supabase.from("my_trips").select("role").eq("id", tripId).maybeSingle(),
  ]);
  if (error) return { error: dbErrorMessage(error) };
  if (data === null) return { error: "Nie ma takiego wyjazdu." };
  if (membership.data?.role !== "owner" && membership.data?.role !== "editor") return { error: "Przeliczać może organizator albo edytor." };
  const payload = data as PullPayload;
  const { doc } = stateFromPayload(payload);
  const locked = lockedRefs(payload.tables);
  const refs = new Set(doc.items.filter((item) => item.kind === "transport" && !locked.has(item.ref)).map((item) => item.ref));

  const { doc: routed, results } = await routeLegs(doc, route, refs);
  const done = new Set(results.filter((result) => result.status === "routed").map((result) => result.ref));
  const changed = routed.items.filter((item) => done.has(item.ref));
  if (changed.length > 0) {
    try {
      await saveMergeEdit(supabase, tripId, { doc: TripDocument.parse(routed), created: [], changed, others: [], removed: [], kept: [], copied: {} }, refIndex(payload.tables));
    } catch (e) {
      return { error: `Nie zapisano tras: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  const count = (status: string) => results.filter((result) => result.status === status).length;
  // Największe różnice wobec szacunku — żeby było widać, co się zmieniło.
  const diffs = results
    .filter((result) => result.status === "routed" && result.before?.durationMin !== undefined)
    .map((result) => ({ title: result.title, from: result.before!.durationMin!, to: result.after!.durationMin }))
    .sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from))
    .slice(0, 3)
    .filter((each) => each.from !== each.to)
    .map((each) => `„${each.title}” ${each.from} → ${each.to} min`);
  const skipped = [
    count("no_coordinates") > 0 ? `${count("no_coordinates")} bez współrzędnych` : null,
    count("not_found") > 0 ? `${count("not_found")} bez trasy w OSM` : null,
    count("failed") > 0 ? `${count("failed")} z błędem usługi` : null,
    count("skipped_limit") > 0 ? `${count("skipped_limit")} ponad limit na raz` : null,
    locked.size > 0 && doc.items.some((item) => item.kind === "transport" && locked.has(item.ref)) ? "zmienione ręcznie pominięte" : null,
  ].filter((each) => each !== null);
  return {
    ok: `Przeliczono ${changed.length} przejazdów.${diffs.length > 0 ? ` Największe zmiany: ${diffs.join("; ")}.` : ""}${skipped.length > 0 ? ` Pominięte: ${skipped.join(", ")}.` : ""}`,
  };
}

/**
 * Trasa jednego przejazdu po zmianie „skąd” i „dokąd” albo na żądanie, także dla punktu zmienionego
 * ręcznie. Dystans z planu nie blokuje wyniku (`mismatch`), bo użytkownik sam wskazał końce.
 * Koniec bez współrzędnych jest szukany po nazwie (Geoapify); współrzędne zapisują się razem z trasą,
 * a komunikat mówi, co znaleziono, żeby dało się wychwycić inną miejscowość o tej samej nazwie.
 * Przejazd z własnym przebiegiem („Jedź przez”, własny link) zapisuje się też w „Trasach” (`carRouteFromItem`),
 * więc zostaje po usunięciu punktu i da się go podpiąć gdzie indziej.
 */
export async function routeItem(tripId: string, itemRef: string): Promise<FormState> {
  const { supabase } = await requireUser(`/trips/${tripId}/item/${itemRef}`);
  const denied = await aiAccessError();
  if (denied) return { error: `Zapisano bez przeliczenia trasy: ${denied}` };
  const route = routeLookup();
  if (route === null) return { error: "Zapisano bez przeliczenia trasy: serwer nie ma klucza OPENROUTESERVICE_API_KEY." };
  const [{ data, error }, briefRow] = await Promise.all([
    supabase.rpc("pull_changes", { p_trip: tripId, p_since: 0 }),
    supabase.from("trip_brief").select("brief").eq("trip_id", tripId).maybeSingle(),
  ]);
  if (error) return { error: dbErrorMessage(error) };
  if (data === null) return { error: "Nie ma takiego wyjazdu." };
  const payload = data as PullPayload;
  const { doc } = stateFromPayload(payload);
  const target = doc.items.find((item) => item.ref === itemRef);
  const geoapify = process.env.GEOAPIFY_API_KEY ?? "";
  const brief = TripBrief.safeParse(briefRow.data?.brief);
  const located = target === undefined || geoapify === "" ? [] : await locateLegEnds(doc, target, geoapifyLookup(geoapify), countriesFor(brief.success ? brief.data : null, doc.trip.primaryTz));
  const placed = new Map(located.map(({ place }) => [place.ref, place]));
  const open = {
    ...doc,
    places: doc.places.map((place) => placed.get(place.ref) ?? place),
    items: doc.items.map((item) => (item.ref === itemRef && item.leg !== undefined ? { ...item, leg: { ...item.leg, distanceKm: undefined } } : item)),
  };
  // „Jedź przez” z edytora przejazdu, a bez niego punkty pośrednie własnego linku Google (przeciągnięta trasa,
  // przystanki) prowadzą trasę z openrouteservice.
  const own = target?.leg?.via ?? [];
  const link = own.length > 0 ? { vias: own, status: "own" as const } : await googleLinkVias(target?.leg?.routeUrl);
  const { doc: routed, results } = await routeLegs(open, route, new Set([itemRef]), link.vias.length > 0 ? { [itemRef]: link.vias } : {});
  const result = results[0];
  if (result?.status !== "routed") {
    const why: Record<string, string> = {
      no_coordinates: "nie udało się znaleźć miejsca startu albo celu po nazwie. Przypnij je na stronie „Miejsca” i użyj „Przelicz trasę”.",
      not_found: "nie znaleziono trasy między tymi miejscami.",
      failed: "usługa tras nie odpowiedziała, spróbuj za chwilę.",
    };
    return { error: `Nie przeliczono trasy: ${why[result?.status ?? ""] ?? "ten środek transportu nie ma tras."} Czas przejazdu to stary szacunek.` };
  }
  const custom = own.length > 0 || target?.leg?.routeUrl !== undefined;
  const library = custom ? carRouteFromItem(routed, itemRef, `id-${uuidv7()}`) : null;
  try {
    const final = TripDocument.parse(library?.doc ?? routed);
    const changed = final.items.filter((item) => item.ref === itemRef);
    let ids = refIndex(payload.tables);
    const owner = new Map(COLLECTIONS.flatMap((collection) => (doc[collection] as { ref?: string }[]).flatMap((element) => (element.ref ? [[element.ref, collection] as const] : []))));
    const index = { idOf: (ref: string) => ids[ref]!, collectionOf: (ref: string) => owner.get(ref) };
    for (const { place } of located) {
      const { error: placeError } = await supabase.from("places").update(rowForUpdate("places", place, index) as never).eq("id", index.idOf(place.ref));
      if (placeError) throw new Error(dbErrorMessage(placeError));
    }
    if (library !== null) {
      const track = final.tracks.find((each) => each.ref === library.track.ref)!;
      ids = await saveElements(supabase, tripId, final, [{ collection: "tracks", element: track, op: library.created ? "insert" : "update" }], ids);
    }
    await saveMergeEdit(supabase, tripId, { doc: final, created: [], changed, others: [], removed: [], kept: [], copied: {} }, ids);
  } catch (e) {
    return { error: `Nie zapisano trasy: ${e instanceof Error ? e.message : String(e)}` };
  }
  refresh();
  const minutes = result.after!.durationMin;
  const foundAs = located.map((each) => `„${each.place.name}” to ${each.foundAs}`).join(", ");
  const viaNote = {
    own: ` Trasa idzie przez ${link.vias.length} ${pluralForm(link.vias.length, ["punkt", "punkty", "punktów"])} z „Jedź przez”.`,
    vias: ` Trasa idzie przez ${link.vias.length} ${pluralForm(link.vias.length, ["punkt pośredni", "punkty pośrednie", "punktów pośrednich"])} z Twojego linku Google.`,
    none: " Twój link Google ma tylko start i cel, bez punktów pośrednich, więc drogę wybrał openrouteservice i może iść inaczej niż Google. Żeby trasa szła Twoją drogą, wpisz w „Jedź przez” współrzędne miejsca na tej drodze (np. miejscowości po drodze).",
    unresolved: " Nie udało się rozwinąć Twojego linku Google, więc trasa idzie od „skąd” do „dokąd”.",
    not_google: "",
  }[link.status];
  const saved = library === null ? "" : library.created ? ` Zapisano w „Trasach” jako „${library.track.name}”.` : ` Zaktualizowano trasę „${library.track.name}” w „Trasach”.`;
  return { ok: `Trasa przeliczona: ${Math.round(result.after!.distanceKm)} km, ${formatMinutes(minutes)}. Plan dnia się zmienił.${viaNote}${saved}${foundAs === "" ? "" : ` Znalezione po nazwie: ${foundAs}. Jeśli to inne miejsce, przypnij je na stronie „Miejsca”.`}` };
}

/**
 * „Uzupełnij współrzędne miejsc”: miejsca planu bez współrzędnych szukane w Geoapify (dane OSM)
 * tą samą logiką co w „Zaplanuj z AI” — kraj z briefu albo ze strefy wyjazdu, trafienia daleko
 * od reszty planu odrzucone. Pinezek (`provider: user`) i miejsc ze współrzędnymi nie rusza.
 * Bez współrzędnych nie ma tras (ORS), słońca dla bazy ani punktów na mapie w telefonie.
 */
export async function groundTrip(tripId: string): Promise<FormState> {
  const { supabase } = await requireUser(`/trips/${tripId}/plan`);
  const denied = await aiAccessError();
  if (denied) return { error: denied };
  const key = process.env.GEOAPIFY_API_KEY ?? "";
  if (key === "") return { error: "Serwer nie ma klucza GEOAPIFY_API_KEY." };
  const [{ data, error }, membership, briefRow] = await Promise.all([
    supabase.rpc("pull_changes", { p_trip: tripId, p_since: 0 }),
    supabase.from("my_trips").select("role").eq("id", tripId).maybeSingle(),
    supabase.from("trip_brief").select("brief").eq("trip_id", tripId).maybeSingle(),
  ]);
  if (error) return { error: dbErrorMessage(error) };
  if (data === null) return { error: "Nie ma takiego wyjazdu." };
  if (membership.data?.role !== "owner" && membership.data?.role !== "editor") return { error: "Uzupełniać może organizator albo edytor." };
  const payload = data as PullPayload;
  const { doc } = stateFromPayload(payload);
  const brief = TripBrief.safeParse(briefRow.data?.brief);
  const countries = countriesFor(brief.success ? brief.data : null, doc.trip.primaryTz);
  if (countries.length === 0) return { error: `Nie wiem, w jakim kraju szukać (strefa ${doc.trip.primaryTz}) — podaj kraj w briefie wyjazdu.` };

  const missing = doc.places.filter((place) => place.lat === undefined && place.provider !== "user");
  if (missing.length === 0) return { ok: "Wszystkie miejsca mają już współrzędne." };
  const anchors = doc.places.flatMap((place) => (place.lat !== undefined && place.lng !== undefined ? [{ lat: place.lat, lng: place.lng }] : []));
  const results = await groundPlaces(
    missing.map((place) => ({ ref: place.ref, name: place.name, ...(place.searchName ? { searchName: place.searchName } : {}), ...(place.category ? { category: place.category } : {}) })),
    { countries, kind: brief.success ? brief.data.location.kind : "region", lookup: geoapifyLookup(key), anchors },
  );

  const ids = refIndex(payload.tables);
  const owner = new Map(COLLECTIONS.flatMap((collection) => (doc[collection] as { ref?: string }[]).flatMap((element) => (element.ref ? [[element.ref, collection] as const] : []))));
  const index = { idOf: (ref: string) => ids[ref]!, collectionOf: (ref: string) => owner.get(ref) };
  const filled: string[] = [];
  for (const result of results) {
    if (result.status !== "found") continue;
    const place = missing.find((each) => each.ref === result.ref)!;
    const next = withCoordinates(place, result.hit, { openingHours: true });
    const { error: saveError } = await supabase.from("places").update(rowForUpdate("places", next, index) as never).eq("id", index.idOf(place.ref));
    if (saveError) return { error: `Zapisano ${filled.length} miejsc, potem błąd: ${dbErrorMessage(saveError)}` };
    filled.push(place.name);
  }
  const named = (status: string) => results.flatMap((result, i) => (result.status === status ? [missing[i]!.name] : []));
  const list = (names: string[]) => names.slice(0, 5).map((name) => `„${name}”`).join(", ") + (names.length > 5 ? ` i ${names.length - 5} innych` : "");
  const notFound = named("not_found");
  const rejected = named("rejected");
  const skipped = named("skipped");
  return {
    ok: [
      `Uzupełniono ${filled.length} z ${missing.length} miejsc.`,
      notFound.length > 0 ? `Nie znaleziono: ${list(notFound)}.` : "",
      rejected.length > 0 ? `Odrzucone (za daleko od reszty planu): ${list(rejected)}.` : "",
      skipped.length > 0 ? `Pominięte (opisowe albo prywatne): ${skipped.length}.` : "",
    ].filter((each) => each !== "").join(" "),
  };
}

/**
 * Ręczne przypięcie miejsca: wklejone współrzędne albo link z mapy (`parseCoordinates`). Miejsce
 * dostaje `provider: user` — „Uzupełnij współrzędne” już go nie ruszy. O prawie decyduje RLS.
 */
export async function pinPlace(tripId: string, placeId: string, text: string): Promise<FormState> {
  const point = parseCoordinates(text);
  if (point === null) return { error: "Nie widzę tu współrzędnych. Wklej np. „31.6295, -7.9811” albo pełny link z Google Maps lub OpenStreetMap (krótki link maps.app.goo.gl trzeba najpierw otworzyć)." };
  const { supabase } = await requireUser(`/trips/${tripId}/plan`);
  const { data, error } = await supabase
    .from("places")
    .update({ lat: Math.round(point.lat * 1e5) / 1e5, lng: Math.round(point.lng * 1e5) / 1e5, provider: "user" })
    .eq("id", placeId)
    .eq("trip_id", tripId)
    .select("name");
  if (error) return { error: dbErrorMessage(error) };
  if (data.length === 0) return { error: "Brak uprawnień do tej zmiany." };
  refresh();
  return { ok: `Przypięto „${data[0]!.name}”: ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}.` };
}

/** Szukanie miejsca pod inną nazwą (np. nazwą z OpenStreetMap); trafienie zapisuje się z tą nazwą jako `searchName`. */
export async function searchPlace(tripId: string, placeId: string, query: string): Promise<FormState> {
  const text = query.trim();
  if (text === "") return { error: "Wpisz nazwę do wyszukania." };
  const key = process.env.GEOAPIFY_API_KEY ?? "";
  if (key === "") return { error: "Serwer nie ma klucza GEOAPIFY_API_KEY." };
  const { supabase } = await requireUser(`/trips/${tripId}/plan`);
  const denied = await aiAccessError();
  if (denied) return { error: denied };
  const [trip, briefRow] = await Promise.all([
    supabase.from("my_trips").select("primary_tz").eq("id", tripId).maybeSingle(),
    supabase.from("trip_brief").select("brief").eq("trip_id", tripId).maybeSingle(),
  ]);
  const brief = TripBrief.safeParse(briefRow.data?.brief);
  const countries = countriesFor(brief.success ? brief.data : null, trip.data?.primary_tz ?? "");
  if (countries.length === 0) return { error: "Nie wiem, w jakim kraju szukać — podaj kraj w briefie wyjazdu." };
  let hit;
  try {
    hit = await geoapifyLookup(key)(text, countries);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (hit === null) return { error: `Nie znaleziono „${text}”. Spróbuj nazwy z OpenStreetMap albo wklej współrzędne.` };
  const { data, error } = await supabase
    .from("places")
    .update({ lat: Math.round(hit.lat * 1e5) / 1e5, lng: Math.round(hit.lng * 1e5) / 1e5, provider: "osm", search_name: text })
    .eq("id", placeId)
    .eq("trip_id", tripId)
    .select("name");
  if (error) return { error: dbErrorMessage(error) };
  if (data.length === 0) return { error: "Brak uprawnień do tej zmiany." };
  refresh();
  return { ok: `„${data[0]!.name}” → ${hit.displayName}. Jeśli to nie to miejsce, wklej współrzędne.` };
}
