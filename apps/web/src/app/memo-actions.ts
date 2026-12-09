"use server";

import { MemoInput, type MemoTarget, memoRow } from "@expeditionplan/core";
import { dbErrorMessage, refIndex, uuidv7 } from "@expeditionplan/sync";
import { refresh } from "next/cache";
import { z } from "zod";

import type { FormState } from "@/app/actions";
import { requireUser } from "@/lib/auth";
import { pullTrip, validationError } from "@/lib/trip-snapshot";

/**
 * Dopiski do punktu planu i noclegu (`plan_memos`, `core/plan-memos.ts`): dopisuje każdy uczestnik, zmienia
 * i usuwa autor, organizator i edytor — pilnuje tego RLS. To notatka osoby, nie zmiana planu, więc bez trybu
 * edycji. Na telefonie to samo idzie przez outbox (`saveMemo`), także bez sieci.
 */

const Uuid = z.uuid();
const Target = z.union([z.object({ itemRef: z.string().min(1) }), z.object({ placeRef: z.string().min(1) }), z.object({ bookingRef: z.string().min(1) })]);

/** Nowy dopisek (`memoId` null) albo poprawka istniejącego. */
export async function saveMemoAction(tripId: string, memoId: string | null, target: MemoTarget, input: MemoInput): Promise<FormState> {
  const ids = z.object({ trip: Uuid, memo: Uuid.nullable(), target: Target }).safeParse({ trip: tripId, memo: memoId, target });
  if (!ids.success) return { error: "Niepoprawny dopisek." };
  const parsed = MemoInput.safeParse(input);
  if (!parsed.success) return { error: validationError(parsed.error) };
  const { supabase } = await requireUser(`/trips/${tripId}/plan`);
  const pulled = await pullTrip(supabase, tripId);
  if (pulled.error !== undefined) return { error: pulled.error };
  let row;
  try {
    row = memoRow(tripId, memoId ?? uuidv7(), ids.data.target as MemoTarget, parsed.data, refIndex(pulled.payload.tables));
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const { error } = await supabase.from("plan_memos").upsert({ ...row, deleted_at: null }, { onConflict: "id" });
  if (error) return { error: dbErrorMessage(error, "Nie zapisano dopisku. Spróbuj jeszcze raz.") };
  refresh();
  return { ok: "Zapisano dopisek." };
}

/** Usunięcie dopisku (miękkie; baza czyści przy tym treść). */
export async function removeMemoAction(tripId: string, memoId: string): Promise<FormState> {
  if (!z.object({ trip: Uuid, memo: Uuid }).safeParse({ trip: tripId, memo: memoId }).success) return { error: "Niepoprawny dopisek." };
  const { supabase } = await requireUser(`/trips/${tripId}/plan`);
  const { data, error } = await supabase.from("plan_memos").update({ deleted_at: new Date().toISOString() }).eq("id", memoId).eq("trip_id", tripId).select("id");
  if (error) return { error: dbErrorMessage(error, "Nie usunięto dopisku. Spróbuj jeszcze raz.") };
  if ((data ?? []).length === 0) return { error: "Brak uprawnień do usunięcia tego dopisku." };
  refresh();
  return { ok: "Usunięto dopisek." };
}
