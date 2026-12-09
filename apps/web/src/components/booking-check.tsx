"use client";

import { BOOKING_CHECK_STATE, FLIGHT_STATUS, type StoredBookingCheck } from "@expeditionplan/core";
import Link from "next/link";
import { useActionState, useState, useTransition } from "react";

import type { FormState } from "@/app/actions";
import { applyBookingCheck, dismissBookingCheck, runBookingCheck } from "@/app/booking-check-actions";
import { GlobeIcon } from "@/components/icons";
import { bookingAnchor } from "@/lib/booking-link";

type Run = { id: string; createdAt: string; stored: StoredBookingCheck };
type Preview = Record<string, { ok: boolean; text: string }[]>;

const TONE = { ok: "msg-ok", changed: "text-amber-700 dark:text-amber-400", cancelled: "msg-error", unknown: "text-zinc-500" } as const;
const ORDER = { cancelled: 0, changed: 1, unknown: 2, ok: 3 } as const;

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/**
 * „Sprawdź rezerwacje” (strona dostrajania): czy loty i wydarzenia z rezerwacji są aktualne (`app/booking-check-actions.ts`).
 * Stan każdej rezerwacji z faktów, potem propozycje zmian w planie z podglądem operacji (✓/✗) — „Zastosuj” albo „odrzuć”.
 */
export function BookingCheck({ tripId, run, bookings, previews }: { tripId: string; run: Run | null; bookings: Record<string, string>; previews: Preview }) {
  const [state, action, pending] = useActionState(runBookingCheck.bind(null, tripId), {});
  const [result, setResult] = useState<FormState>({});
  const [busy, start] = useTransition();
  const stored = run?.stored;
  const rows = stored === undefined ? [] : [...stored.check.bookings].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const open = stored === undefined ? [] : stored.check.suggestions.filter((each) => !stored.applied.includes(each.id) && !stored.dismissed.includes(each.id));
  const booking = (ref: string) => (
    <Link href={`/trips/${tripId}/logistics#${bookingAnchor(ref)}`} title="Rezerwacja" className="btn-mini">
      🎫 {bookings[ref] ?? ref}
    </Link>
  );
  const act = (fn: () => Promise<FormState>) => start(async () => setResult(await fn()));
  const usedFlights = stored !== undefined && stored.flights.some((each) => each.fact !== undefined);

  return (
    <section className="card flex flex-col gap-3 p-4 text-sm">
      <h2 className="card-title">Sprawdź rezerwacje</h2>
      <p className="text-zinc-600 dark:text-zinc-400">
        Czy loty i wydarzenia z rezerwacji są wciąż aktualne: loty z numerem sprawdzam w AeroDataBox (zmiana rozkładu, opóźnienie, odwołanie), bilety i wydarzenia na ich własnej stronie z linku rezerwacji albo
        miejsca. AI porównuje to z planem i proponuje zmiany — do planu trafiają dopiero po „Zastosuj”.
      </p>
      <form action={action} className="flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          Wiadomość o zmianie (opcjonalnie) — np. mail od linii lotniczej albo organizatora wydarzenia
          <textarea name="pasted" maxLength={6000} rows={3} className="field px-2 py-1 text-sm" disabled={pending} placeholder="Wklej treść wiadomości" />
        </label>
        <p>
          <button disabled={pending} className="btn-primary btn-sm">
            {pending ? "Sprawdzam… (do 2 min)" : run === null ? "Sprawdź rezerwacje z AI" : "Sprawdź od nowa"}
          </button>
        </p>
      </form>
      {state.error && <p className="text-xs msg-error">{state.error}</p>}
      {state.ok && <p className="text-xs msg-ok">{state.ok}</p>}

      {run !== null && stored !== undefined && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-zinc-500">
            Sprawdzenie z {new Date(run.createdAt).toLocaleString("pl-PL", { dateStyle: "medium", timeStyle: "short" })}
            {stored.pasted ? " (z wklejoną wiadomością)" : ""} — stan lotów zmienia się do ostatniej chwili.
            {stored.applied.length > 0 ? ` Zastosowane: ${stored.applied.length}.` : ""}
            {stored.dismissed.length > 0 ? ` Odrzucone: ${stored.dismissed.length}.` : ""}
          </p>
          <p className="panel-ai p-3">{stored.check.summary}</p>

          {rows.length > 0 && (
            <ul className="flex flex-col gap-2">
              {rows.map((row) => {
                const flight = stored.flights.find((each) => each.bookingRef === row.bookingRef);
                const page = stored.pages.find((each) => each.bookingRef === row.bookingRef);
                return (
                  <li key={row.bookingRef} className="panel flex flex-col gap-1 p-3">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className={`text-xs font-semibold uppercase ${TONE[row.state]}`}>{BOOKING_CHECK_STATE[row.state]}</span>
                      {booking(row.bookingRef)}
                      {flight && (
                        <span className="text-xs text-zinc-500">
                          {flight.number}
                          {flight.fact ? ` · ${FLIGHT_STATUS[flight.fact.status] ?? flight.fact.status}${flight.fact.live ? "" : " · rozkład"}` : ""}
                        </span>
                      )}
                      {page && (
                        <a href={page.url} title={page.url} target="_blank" rel="noreferrer" className="btn-web">
                          <GlobeIcon className="size-3.5" />
                          {host(page.url)}
                        </a>
                      )}
                    </p>
                    <p>{row.detail}</p>
                    {flight?.problem && <p className="text-xs text-zinc-500">Lot: {flight.problem}</p>}
                    {page?.problem && <p className="text-xs text-zinc-500">Strona: {page.problem}</p>}
                  </li>
                );
              })}
            </ul>
          )}

          {open.length > 0 && (
            <>
              <h3 className="mt-1 font-semibold">Propozycje zmian w planie</h3>
              <ul className="flex flex-col gap-2">
                {open.map((suggestion) => (
                  <li key={suggestion.id} className="panel-ai flex flex-col gap-1 p-3">
                    <p className="flex flex-wrap items-baseline gap-2">
                      <strong className="flex-1">{suggestion.title}</strong>
                      {suggestion.bookingRef && booking(suggestion.bookingRef)}
                    </p>
                    <p className="text-zinc-600 dark:text-zinc-400">{suggestion.why}</p>
                    <ul className="flex flex-col gap-0.5 text-xs">
                      {(previews[suggestion.id] ?? []).map((each, index) => (
                        <li key={index} className={each.ok ? "" : "text-zinc-500 line-through"}>
                          {each.ok ? "✓" : "✗"} {each.text}
                        </li>
                      ))}
                    </ul>
                    <p className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy || !(previews[suggestion.id] ?? []).some((each) => each.ok)} onClick={() => act(() => applyBookingCheck(tripId, run.id, suggestion.id))} className="btn-primary btn-sm">
                        Zastosuj
                      </button>
                      <button type="button" disabled={busy} onClick={() => act(() => dismissBookingCheck(tripId, run.id, suggestion.id))} className="btn-mini btn-mini-danger">
                        odrzuć
                      </button>
                    </p>
                  </li>
                ))}
              </ul>
            </>
          )}
          {result.error && <p className="text-xs msg-error">{result.error}</p>}
          {result.ok && <p className="text-xs msg-ok">{result.ok}</p>}

          {stored.skipped.length > 0 && (
            <details className="text-xs text-zinc-500">
              <summary>Nie sprawdzono: {stored.skipped.length}</summary>
              <ul className="mt-1 flex flex-col gap-1">
                {stored.skipped.map((each) => (
                  <li key={each.bookingRef} className="flex flex-wrap items-center gap-1">
                    {booking(each.bookingRef)} {each.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="text-xs text-zinc-500">
            {usedFlights && (
              <>
                Dane lotów:{" "}
                <a href="https://aerodatabox.com/" target="_blank" rel="noreferrer" className="underline">
                  AeroDataBox
                </a>{" "}
                — mogą być opóźnione albo niepełne.{" "}
              </>
            )}
            Ostateczne godziny potwierdzaj u przewoźnika i organizatora.
          </p>
        </div>
      )}
    </section>
  );
}
