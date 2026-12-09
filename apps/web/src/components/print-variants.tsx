"use client";

import { plural } from "@expeditionplan/core";
import { type ReactNode, useState } from "react";

import { PrintButton } from "@/components/print-button";

/**
 * Kartka wydruku z wyborem „tylko wybrane warianty” / „wszystkie warianty”. Serwer rysuje oba: niewybrane warianty
 * dnia są w ramkach `group-data-[variants=chosen]:hidden`, a ramka wybranego wariantu i znaczniki różnic mają klasy
 * `group-data-[variants=all]:…`, więc przełącznik tylko zmienia atrybut, bez ponownego ładowania.
 */
export function PrintVariants({ back, alternatives, className, children }: { back: ReactNode; alternatives: number; className: string; children: ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <article className={`group ${className}`} data-variants={all ? "all" : "chosen"}>
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        {back}
        <div className="flex flex-wrap items-center gap-2">
          {alternatives > 0 && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Warianty na wydruku">
              <button type="button" className="toggle-chip" aria-pressed={!all} onClick={() => setAll(false)}>
                Wybrane warianty
              </button>
              <button type="button" className="toggle-chip" aria-pressed={all} onClick={() => setAll(true)}>
                Wszystkie warianty (+{plural(alternatives, ["inny", "inne", "innych"])})
              </button>
            </div>
          )}
          <PrintButton />
        </div>
      </div>
      {children}
    </article>
  );
}
