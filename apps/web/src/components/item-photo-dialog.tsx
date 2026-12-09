"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { DialogTitle } from "@/components/dialog-title";
import { type JournalDay, JournalNew } from "@/components/journal-editor";

/** Punkt planu, do którego dodaje się zdjęcia z planu dnia (id wierszy z bazy). */
export type PhotoSubject = { tripId: string; itemId: string | undefined; title: string; day: JournalDay | undefined; plannedTime?: string; cardHref?: string; count: number };

/**
 * Okno „Zdjęcia” z wiersza planu dnia: ten sam nowy wpis dziennika przy punkcie co na karcie punktu (`JournalNew`),
 * dzień punktu stały, godzina z EXIF albo planowana. Zapis odświeża stronę, więc widok planu i okno zaczynają od nowa.
 */
export function ItemPhotoDialog({ subject, onClose }: { subject: PhotoSubject; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const close = () => dialog.current?.close();
  return createPortal(
    <dialog ref={dialog} onClose={onClose} aria-label={`Zdjęcia: ${subject.title}`} className="card dialog">
      <div className="flex flex-col gap-3">
        <DialogTitle onClose={close}>
          <h2>📷 {subject.title}</h2>
          <p className="text-xs text-zinc-500">Każde zdjęcie to osobny wpis w „Dzienniku” przy tym punkcie; widzą je wszyscy uczestnicy.</p>
        </DialogTitle>
        {subject.itemId === undefined || subject.day === undefined ? (
          <p className="text-sm text-zinc-500">Ten punkt nie jest jeszcze zapisany w dniu planu — zdjęcia da się dodać po zapisie.</p>
        ) : (
          <JournalNew tripId={subject.tripId} days={[subject.day]} tz={subject.day.tz} itemId={subject.itemId} {...(subject.plannedTime !== undefined ? { plannedTime: subject.plannedTime } : {})} dialog={{ onClose: close }} />
        )}
        {subject.cardHref !== undefined && subject.count > 0 && (
          <p className="text-sm">
            <Link href={subject.cardHref} className="btn-mini">
              {subject.count === 1 ? "zdjęcie" : `zdjęcia (${subject.count})`} na karcie punktu
            </Link>
          </p>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
