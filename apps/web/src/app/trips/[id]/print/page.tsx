import type { Metadata } from "next";
import { activeVariants, BOOKING_KIND, CONTACT_ROLE, dayLabel, dayVariantLabels, flightLine, flightOf, guideFor, type GuideRow, instantToZoned, itemIcon, itemsForDay, planLegLine, routeStopsLabel, routeStopTime, scheduleDay, shortDate, transitLines, type TripDocument } from "@expeditionplan/core";
import { dbLoadError, type PullPayload, refIndex, stateFromPayload } from "@expeditionplan/sync";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { itemRouteLinks, RouteSiteLink } from "@/components/route-site-link";
import { PrintVariants } from "@/components/print-variants";
import { Loading } from "@/components/shell";
import { requireUser } from "@/lib/auth";
import { tripDates } from "@/lib/labels";
import { chosenVariantsFromCookie } from "@/lib/plan-variants-server";
import { tripStatsView } from "@/lib/trip-stats";

export const metadata: Metadata = { title: "Wydruk planu — Expedition Planner" };

/**
 * Plan do druku / PDF (zapas na papierze): kontakty, rezerwacje i dni z godzinami z silnika
 * (scenariusz optymistyczny, warianty i zdarzenia jak w planie), pod opisanymi punktami skrót
 * przewodnika (opis i trzy ciekawostki, raz na miejsce). Warianty jak w widoku planu (ciasteczko `warianty_<trip>`,
 * inaczej wybrane w planie); „Wszystkie warianty” dopisuje pod dniem punkty niewybranych wariantów z godzinami
 * policzonymi dla nich. Jasna kartka niezależnie od motywu; przy druku znikają przyciski.
 */

type Doc = TripDocument;
type Booking = Doc["bookings"][number];
type Row = ReturnType<typeof scheduleDay>["items"][number];
type Options = NonNullable<Parameters<typeof scheduleDay>[2]>;

/** Godziny dnia z silnika; gdy się nie da policzyć — same punkty dnia (te same warianty), bez godzin. */
function dayRows(doc: Doc, dayRef: string, options: Options): { rows: Row[]; schedule: ReturnType<typeof scheduleDay> | null } {
  try {
    const schedule = scheduleDay(doc, dayRef, options);
    return { rows: schedule.items, schedule };
  } catch {
    const rows = itemsForDay(doc, dayRef, options).map((item) => ({ ref: item.ref, title: item.title, startLocal: "", endLocal: "", durationMin: 0 }) as Row);
    return { rows, schedule: null };
  }
}

/**
 * Niewybrane warianty, które zmieniają ten dzień: cały plan dnia z tym wariantem (godziny liczone dla niego), punkty,
 * których wybrany plan nie ma (`added`), i punkty wybranego planu, których w tym wariancie nie ma (`replaces`).
 */
function otherVariants(doc: Doc, dayRef: string, options: Options, chosenRows: Row[]) {
  const active = activeVariants(doc, options.activeVariants);
  const chosen = new Set(chosenRows.map((row) => row.ref));
  return doc.variantGroups
    .filter((group) => group.scope !== "booking" && group.scope !== "poll")
    .flatMap((group) =>
      doc.variants
        .filter((variant) => variant.groupRef === group.ref && !active.has(variant.ref))
        .flatMap((variant) => {
          const { rows } = dayRows(doc, dayRef, { ...options, activeVariants: { ...options.activeVariants, [group.ref]: variant.ref } });
          const shown = new Set(rows.map((row) => row.ref));
          const replaces = chosenRows.filter((row) => !shown.has(row.ref)).map((row) => row.ref);
          const added = new Set(rows.filter((row) => !chosen.has(row.ref)).map((row) => row.ref));
          if (added.size === 0 && replaces.length === 0) return [];
          const current = doc.variants.find((each) => each.groupRef === group.ref && active.has(each.ref));
          return [{ key: variant.ref, groupRef: group.ref, title: group.title, label: variant.label, current: current?.label, rows, added, replaces }];
        }),
    );
}


/** Ramka jednego wariantu dnia w trybie „wszystkie warianty” (w trybie „wybrane” wybrany plan stoi bez ramki). */
const variantBox = "group-data-[variants=all]:break-inside-avoid group-data-[variants=all]:mt-1 group-data-[variants=all]:rounded group-data-[variants=all]:border-2 group-data-[variants=all]:border-zinc-700";
const variantHead = "border-b-2 border-zinc-700 bg-zinc-100 px-2 py-0.5 text-sm font-bold print:bg-transparent";

const at = (time: Booking["start"]) => (time ? `${shortDate(time.date)}${time.time ? ` ${time.precision === "approx" ? "ok. " : ""}${time.time}` : ""}` : "");

export default function PrintPage(props: PageProps<"/trips/[id]/print">) {
  return (
    <div className="min-h-screen bg-white text-zinc-900 print:min-h-0">
      <Suspense fallback={<Loading />}>
        <PrintDoc params={props.params} />
      </Suspense>
    </div>
  );
}

async function PrintDoc({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase } = await requireUser(`/trips/${id}/print`);
  const [{ data, error }, chosen] = await Promise.all([supabase.rpc("pull_changes", { p_trip: id, p_since: 0 }), chosenVariantsFromCookie(id)]);
  if (error) return <p className="p-6 text-sm msg-error">{dbLoadError(error)}</p>;
  if (data === null) notFound();
  const payload = data as PullPayload;
  const { doc, inputs } = stateFromPayload(payload);
  const ids = refIndex(payload.tables);
  const guides = (payload.tables as unknown as { audio_guides?: GuideRow[] }).audio_guides ?? [];
  /** Miejsca, których przewodnik już jest na kartce — drugi punkt w tym samym miejscu go nie powtarza. */
  const printed = new Set<string>();
  const places = new Map(doc.places.map((place) => [place.ref, place]));
  const items = new Map(doc.items.map((item) => [item.ref, item]));
  // Wybór z widoku planu tylko dla wariantów, które plan jeszcze ma.
  const viewed = Object.fromEntries(Object.entries(chosen).filter(([group, ref]) => doc.variants.some((variant) => variant.ref === ref && variant.groupRef === group)));
  const options: Options = { scenario: "optimistic", activeVariants: { ...inputs.activeVariants, ...viewed }, delays: inputs.delays, skipRefs: inputs.skipRefs, done: inputs.done, pulled: inputs.pulled };
  const contacts = doc.contacts.filter((contact) => contact.phone || contact.email);
  const bookings = doc.bookings.filter((booking) => !["idea", "candidate", "cancelled"].includes(booking.status));
  const stats = tripStatsView(doc, options);
  const active = activeVariants(doc, options.activeVariants);
  const days = doc.days.map((day) => {
    const { rows, schedule } = dayRows(doc, day.ref, options);
    const others = otherVariants(doc, day.ref, options, rows);
    // Grupy, które ten dzień zmieniają (także całego wyjazdu): nagłówek ramki wybranego planu w trybie „wszystkie”.
    const groups = [...new Map(others.map((other) => [other.groupRef, other.current === undefined ? other.title : `${other.title}: ${other.current}`])).values()];
    return { day, rows, schedule, chosen: dayVariantLabels(doc, day.ref, active), groups, others, changed: new Set(others.flatMap((other) => other.replaces)) };
  });
  const alternatives = days.reduce((sum, each) => sum + each.others.length, 0);

  /**
   * Wiersz punktu; `withGuide: false` w niewybranych wariantach — skrót przewodnika jest tylko w wybranym planie.
   * `marked` = punkt, którym warianty dnia się różnią: w trybie „wszystkie” gruby pasek z lewej i ◆ przed nazwą.
   */
  const itemRow = (row: Row, { withGuide = true, marked = false }: { withGuide?: boolean; marked?: boolean } = {}) => {
    const item = items.get(row.ref);
    const place = item?.placeRef === undefined ? undefined : places.get(item.placeRef)?.name;
    const leg = item === undefined ? null : [transitLines(item), planLegLine(doc, item)].filter(Boolean).join(" · ") || null;
    const flight = item === undefined ? undefined : flightOf(doc, item);
    const extra = [place, leg, routeStopsLabel(row), flight ? flightLine(flight) : undefined].filter(Boolean).join(" · ");
    const guideKey = item?.leg?.toPlaceRef ?? item?.placeRef ?? item?.ref;
    const guide = !withGuide || item === undefined || guideKey === undefined || printed.has(guideKey) ? null : guideFor(guides, ids[item.ref], ids[guideKey]);
    if (guide !== null && guideKey !== undefined) printed.add(guideKey);
    return (
      <tr key={row.ref} className="break-inside-avoid border-b border-zinc-100 align-top">
        <td className={`w-24 py-0.5 pr-2 font-mono whitespace-nowrap ${marked ? "group-data-[variants=all]:border-l-4 group-data-[variants=all]:border-zinc-900 group-data-[variants=all]:pl-1.5" : ""}`}>{row.routeStop ? routeStopTime(row.durationMin) : row.startLocal ? `${row.startLocal}–${row.endLocal}` : ""}</td>
        <td className="w-6 py-0.5">{item ? itemIcon(doc, item) : ""}</td>
        <td className={`py-0.5 ${row.routeStop ? "pl-4" : ""}`}>
          {marked && <span className="hidden pr-1 group-data-[variants=all]:inline">◆</span>}
          <strong className="font-semibold">{row.title}</strong>
          {item && itemRouteLinks(doc, item).map(({ url, label }) => <RouteSiteLink key={url} url={url} label={label} className="ml-1.5" />)}
          {extra && <span className="text-zinc-600"> · {extra}</span>}
          {guide && (
            <div className="mt-0.5 mb-1 border-l-2 border-zinc-300 pl-2 text-xs text-zinc-700">
              <p>{guide.summary}</p>
              {guide.facts.length > 0 && (
                <ul className="ml-4 list-disc">
                  {guide.facts.slice(0, 3).map((fact) => (
                    <li key={fact}>{fact}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </td>
      </tr>
    );
  };

  return (
    <PrintVariants
      className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-8 text-sm print:max-w-none print:px-0 print:py-0"
      alternatives={alternatives}
      back={
        <Link href={`/trips/${id}`} className="back-link">
          ← {doc.trip.title}
        </Link>
      }
    >

      <header className="border-b-2 border-zinc-900 pb-3">
        <h1 className="font-display text-3xl font-bold">{doc.trip.title}</h1>
        <p className="text-zinc-600">
          {tripDates(doc.trip.startDate, doc.trip.endDate)} · {doc.days.length} dni · {doc.travelers.length} os.
        </p>
      </header>

      {alternatives > 0 && (
        <p className="hidden text-xs text-zinc-600 group-data-[variants=all]:block">
          Dni z wariantami mają osobną ramkę na każdy wariant: wariant A to wybrany plan, kolejne to cały ten sam dzień w innym wariancie (godziny policzone dla niego). ◆ i gruby pasek z lewej = punkt, którym warianty się różnią.
        </p>
      )}

      {stats !== null && (
        <section className="break-inside-avoid">
          <h2 className="mb-1 text-base font-bold uppercase tracking-wide">Statystyki wyjazdu</h2>
          <table className="w-full border-collapse">
            <tbody>
              {stats.rows.map(([label, value]) => (
                <tr key={label} className="border-b border-zinc-200 align-top">
                  <td className="py-0.5 pr-3 whitespace-nowrap text-zinc-500">{label}</td>
                  <td className="py-0.5">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-zinc-500">{stats.note}</p>
        </section>
      )}

      {contacts.length > 0 && (
        <section className="break-inside-avoid">
          <h2 className="mb-1 text-base font-bold uppercase tracking-wide">Kontakty</h2>
          <ul className="grid gap-x-6 sm:grid-cols-2 print:grid-cols-2">
            {contacts.map((contact) => (
              <li key={contact.ref}>
                <strong>{contact.name}</strong> <span className="text-zinc-500">({CONTACT_ROLE[contact.role]})</span> {contact.phone ?? contact.email}
              </li>
            ))}
          </ul>
        </section>
      )}

      {bookings.length > 0 && (
        <section>
          <h2 className="mb-1 text-base font-bold uppercase tracking-wide">Rezerwacje</h2>
          <table className="w-full border-collapse">
            <tbody>
              {bookings.map((booking) => {
                const place = places.get(booking.startPlaceRef ?? "");
                const when = [at(booking.start), at(booking.end)].filter(Boolean).join(" – ");
                return (
                  <tr key={booking.ref} className="break-inside-avoid border-b border-zinc-200 align-top">
                    <td className="py-1 pr-3 whitespace-nowrap text-zinc-500">{BOOKING_KIND[booking.kind]}</td>
                    <td className="py-1 pr-3">
                      <strong>{booking.title}</strong>
                      {flightLine(booking) ? <span> · {flightLine(booking)}</span> : null}
                      {place?.address ? <span className="block text-zinc-500">{place.address}</span> : null}
                    </td>
                    <td className="py-1 pr-3 whitespace-nowrap">{when}</td>
                    <td className="py-1 font-mono whitespace-nowrap">{booking.confirmationCode ?? ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      {days.map(({ day, rows, schedule, chosen, groups, others, changed }, index) => {
        const base = day.baseRef === undefined ? undefined : places.get(day.baseRef)?.name;
        const sun = schedule?.facts.sun;
        return (
          <section key={day.ref} className="break-inside-avoid-page flex flex-col gap-1">
            <h2 className="border-b border-zinc-400 pb-0.5 text-lg font-bold">
              <span className="text-zinc-500">Dzień {index + 1} · </span>
              {dayLabel(day.date)}
              {day.title ? ` — ${day.title}` : ""}
            </h2>
            <p className="text-xs text-zinc-600">
              {base ? `Nocleg / baza: ${base}` : ""}
              {base && sun?.sunrise != null ? " · " : ""}
              {sun?.sunrise != null && sun.sunset != null ? `wschód ${instantToZoned(sun.sunrise, day.tz).time} · zachód ${instantToZoned(sun.sunset, day.tz).time}` : ""}
            </p>
            {chosen.length > 0 && <p className={`text-xs text-zinc-600 ${others.length > 0 ? "group-data-[variants=all]:hidden" : ""}`}>Wariant: {chosen.join(" · ")}</p>}
            {day.summary && <p className="text-zinc-700">{day.summary}</p>}
            <div className={others.length > 0 ? variantBox : ""}>
              {others.length > 0 && (
                <p className={`hidden group-data-[variants=all]:block ${variantHead}`}>
                  Wariant A: {groups.join(" · ")} <span className="font-normal">(wybrany)</span>
                </p>
              )}
              <table className="w-full border-collapse">
                <tbody>{rows.map((row) => itemRow(row, { marked: changed.has(row.ref) }))}</tbody>
              </table>
            </div>
            {others.map((other, at) => (
              <div key={other.key} className={`${variantBox} group-data-[variants=chosen]:hidden`}>
                <p className={variantHead}>
                  Wariant {String.fromCharCode(66 + at)}: {other.title}: {other.label}
                  {other.current ? <span className="font-normal"> (zamiast „{other.current}”)</span> : null}
                </p>
                {other.replaces.length > 0 && <p className="px-2 pt-1 text-xs text-zinc-600">Bez: {other.replaces.map((ref) => items.get(ref)?.title ?? ref).join(", ")}</p>}
                <table className="w-full border-collapse">
                  <tbody>{other.rows.map((row) => itemRow(row, { withGuide: false, marked: other.added.has(row.ref) }))}</tbody>
                </table>
              </div>
            ))}
          </section>
        );
      })}

      <footer className="border-t border-zinc-300 pt-2 text-xs text-zinc-500">
        Godziny orientacyjne (scenariusz optymistyczny, warianty jak w widoku planu)
        {printed.size > 0 ? " · Opisy miejsc: streszczenia AI artykułów z Wikipedii i Wikivoyage (CC BY-SA 4.0) oraz stron podanych przy opisie" : ""} · Expedition Planner
      </footer>
    </PrintVariants>
  );
}
