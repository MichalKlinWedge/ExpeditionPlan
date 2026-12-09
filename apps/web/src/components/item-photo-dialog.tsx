"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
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

/** Zdjęcie z dziennika przy punkcie planu (podpisany adres z bucketu `journal`; `null` = plik jeszcze idzie z telefonu). */
export type PlanPhoto = { id: string; url: string | null; body: string; author: string };

const STRIP_MAX = 6;

/** Miniatury zdjęć punktu pod wierszem planu dnia; kliknięcie otwiera przeglądarkę zdjęć od tego zdjęcia. */
export function PhotoStrip({ photos, onOpen }: { photos: PlanPhoto[]; onOpen: (index: number) => void }) {
  const shown = photos.filter((photo) => photo.url !== null);
  if (shown.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {shown.slice(0, STRIP_MAX).map((photo, index) => (
        <button key={photo.id} type="button" onClick={() => onOpen(index)} title={photo.body || `Zdjęcie: ${photo.author}`} className="size-12 overflow-hidden rounded border border-zinc-200 dark:border-zinc-700">
          {/* Podpisany URL z bucketu — zwykły <img>, bez optymalizacji Next (adres wygasa). */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.url!} alt={photo.body || "Zdjęcie z wyjazdu"} loading="lazy" className="size-full object-cover" />
        </button>
      ))}
      {shown.length > STRIP_MAX && (
        <button type="button" onClick={() => onOpen(STRIP_MAX)} className="btn-mini">
          +{shown.length - STRIP_MAX}
        </button>
      )}
    </div>
  );
}

/** Zdjęcia punktu w oknie: duże zdjęcie z podpisem i autorem, ← → (też strzałkami z klawiatury). */
export function PhotoViewer({ title, photos, start, cardHref, onClose }: { title: string; photos: PlanPhoto[]; start: number; cardHref?: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = photos.filter((photo) => photo.url !== null);
  const [index, setIndex] = useState(Math.min(start, shown.length - 1));
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const step = (by: number) => setIndex((current) => (current + by + shown.length) % shown.length);
  const photo = shown[index];
  return createPortal(
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current?.close();
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") step(-1);
        if (event.key === "ArrowRight") step(1);
      }}
      aria-label={`Zdjęcia: ${title}`}
      className="card dialog max-w-4xl">
      <div className="flex flex-col gap-3">
        <DialogTitle onClose={() => dialog.current?.close()}>
          <h2>📷 {title}</h2>
          {shown.length > 1 && <p className="text-xs text-zinc-500">{`${index + 1} z ${shown.length}`}</p>}
        </DialogTitle>
        {photo !== undefined && (
          <figure className="flex flex-col gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url!} alt={photo.body || "Zdjęcie z wyjazdu"} className="max-h-[70vh] w-full rounded object-contain" />
            <figcaption className="text-sm">
              {photo.body && <span className="whitespace-pre-line">{photo.body} </span>}
              <span className="text-xs text-zinc-500">— {photo.author}</span>
            </figcaption>
          </figure>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {shown.length > 1 && (
            <>
              <button type="button" onClick={() => step(-1)} className="btn-secondary btn-sm">
                ← Poprzednie
              </button>
              <button type="button" onClick={() => step(1)} className="btn-secondary btn-sm">
                Następne →
              </button>
            </>
          )}
          {cardHref !== undefined && (
            <Link href={cardHref} className="btn-mini ml-auto">
              na karcie punktu
            </Link>
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
