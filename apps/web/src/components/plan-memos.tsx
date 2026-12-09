"use client";

import { canEditMemo, guessMemoKind, MEMO_KIND, MEMO_KINDS, MEMO_LABEL_MAX, MEMO_SUGGESTIONS, MEMO_VALUE_MAX, type MemoKind, type MemoTarget, maskedMemo, memoMapsUrl, memoPhoneUrl, memosFor, memoTitle, type PlanMemo } from "@expeditionplan/core";
import { useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";

import type { FormState } from "@/app/actions";
import { removeMemoAction, saveMemoAction } from "@/app/memo-actions";
import { DialogTitle } from "@/components/dialog-title";

/**
 * Dopiski do punktu planu i noclegu (`core/plan-memos.ts`, tabela `plan_memos`): PIN do drzwi, kod do skrzynki,
 * dokładny adres, numer pokoju, telefon do gospodarza. Dopisuje każdy uczestnik (to notatka osoby, nie zmiana
 * planu — bez „Edytuj”), zmienia autor, organizator i edytor. Kod jest ukryty do „pokaż”, wartość kopiuje się
 * jednym kliknięciem, adres otwiera Mapy Google, numer — połączenie. Pod linkiem publicznym ich nie ma.
 */

export type WebMemos = { tripId: string; list: PlanMemo[]; userId: string; canEditAll: boolean };

/** Okno dopisków: punkt (z dopiskami jego miejsca) albo nocleg. */
export type MemoSubject = { target: MemoTarget; title: string; placeRef?: string; placeName?: string };

/** Jeden dopisek: etykieta, wartość (kod ukryty) i przyciski; `compact` — w wierszu planu, w jednej linii. */
export function MemoEntry({ memo, compact = false, onEdit }: { memo: PlanMemo; compact?: boolean; onEdit?: () => void }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const hidden = memo.kind === "code" && !shown;
  const phone = memo.kind === "phone" ? memoPhoneUrl(memo.value) : null;
  const title = memoTitle(memo);
  const copy = () =>
    void navigator.clipboard.writeText(memo.value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <span className={`inline-flex min-w-0 flex-wrap items-center gap-1 ${compact ? "" : "py-0.5"}`}>
      <span aria-hidden="true">📝</span>
      {title !== "" && <span className="text-zinc-500">{title}:</span>}
      <span className={`${memo.kind === "code" ? "font-mono font-semibold" : ""} ${compact ? "max-w-[28ch] truncate" : "whitespace-pre-wrap break-words"}`} title={compact && !hidden ? memo.value : undefined}>
        {hidden ? maskedMemo(memo.value) : memo.value}
      </span>
      {memo.kind === "code" && (
        <button type="button" onClick={() => setShown(!shown)} className="btn-mini">
          {shown ? "ukryj" : "pokaż"}
        </button>
      )}
      <button type="button" onClick={copy} className="btn-mini" aria-label={`Kopiuj: ${title || memo.value}`}>
        {copied ? "skopiowano ✓" : "kopiuj"}
      </button>
      {memo.kind === "address" && (
        <a href={memoMapsUrl(memo.value)} target="_blank" rel="noreferrer" className="btn-mini">
          mapy
        </a>
      )}
      {phone !== null && (
        <a href={phone} className="btn-mini">
          zadzwoń
        </a>
      )}
      {onEdit && (
        <button type="button" onClick={onEdit} className="btn-mini">
          zmień
        </button>
      )}
    </span>
  );
}

/** Dopiski w wierszu planu: każdy w linii, przycisk „dopiski” otwiera okno z dodawaniem i poprawkami. */
export function MemoLines({ memos, onOpen }: { memos: PlanMemo[]; onOpen: () => void }) {
  if (memos.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      {memos.map((memo) => (
        <MemoEntry key={memo.id} memo={memo} compact />
      ))}
      <span>
        <button type="button" onClick={onOpen} className="btn-mini">
          dopiski…
        </button>
      </span>
    </div>
  );
}

/** Okno dopisków punktu albo noclegu. */
export function MemoDialog({ memos, subject, onClose }: { memos: WebMemos; subject: MemoSubject; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return createPortal(
    <dialog ref={dialog} onClose={onClose} aria-label={`Dopiski: ${subject.title}`} className="card dialog">
      <div className="flex flex-col gap-3">
        <DialogTitle onClose={() => dialog.current?.close()}>
          <h2>📝 {subject.title}</h2>
          <p className="text-xs text-zinc-500">PIN, adres, numer pokoju, telefon — widzą wszyscy uczestnicy, link publiczny nie.</p>
        </DialogTitle>
        <MemoPanel memos={memos} subject={subject} />
      </div>
    </dialog>,
    document.body,
  );
}

/** Lista dopisków z poprawkami i formularzem — w oknie i na karcie punktu. */
export function MemoPanel({ memos, subject }: { memos: WebMemos; subject: MemoSubject }) {
  const [editing, setEditing] = useState<{ memo: PlanMemo | null; target: MemoTarget } | null>(null);
  const own = memosFor(memos.list, subject.target);
  const atPlace = subject.placeRef === undefined || "placeRef" in subject.target ? [] : memosFor(memos.list, { placeRef: subject.placeRef });
  const choice = subject.placeRef === undefined || "placeRef" in subject.target ? undefined : { item: subject.target, place: { placeRef: subject.placeRef } as MemoTarget, placeName: subject.placeName };
  const entry = (memo: PlanMemo) =>
    editing?.memo?.id === memo.id ? (
      <MemoForm key={memo.id} tripId={memos.tripId} memo={memo} target={memo.target} onDone={() => setEditing(null)} />
    ) : (
      <div key={memo.id} className="text-sm">
        <MemoEntry memo={memo} onEdit={canEditMemo(memo, memos.userId, memos.canEditAll) ? () => setEditing({ memo, target: memo.target }) : undefined} />
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      {own.length === 0 && atPlace.length === 0 && editing === null && <p className="text-sm text-zinc-500">Brak dopisków. Dopisz np. PIN do drzwi, dokładny adres albo telefon do gospodarza.</p>}
      {own.map(entry)}
      {atPlace.length > 0 && <p className="text-xs text-zinc-500">Przy miejscu „{subject.placeName ?? "miejsce"}” (widać przy każdym punkcie tutaj):</p>}
      {atPlace.map(entry)}
      {editing !== null && editing.memo === null ? (
        <MemoForm tripId={memos.tripId} memo={null} target={editing.target} choice={choice} onTarget={(target) => setEditing({ memo: null, target })} onDone={() => setEditing(null)} />
      ) : (
        editing === null && (
          <span>
            <button type="button" onClick={() => setEditing({ memo: null, target: subject.target })} className="btn-secondary btn-sm">
              + Dopisek
            </button>
          </span>
        )
      )}
    </div>
  );
}

function MemoForm({
  tripId,
  memo,
  target,
  choice,
  onTarget,
  onDone,
}: {
  tripId: string;
  memo: PlanMemo | null;
  target: MemoTarget;
  /** Nowy dopisek przy punkcie może trafić do jego miejsca (np. adres widoczny przy każdym punkcie tam). */
  choice?: { item: MemoTarget; place: MemoTarget; placeName?: string | undefined };
  onTarget?: (target: MemoTarget) => void;
  onDone: () => void;
}) {
  const [label, setLabel] = useState(memo?.label ?? "");
  const [value, setValue] = useState(memo?.value ?? "");
  const [kind, setKind] = useState<MemoKind | null>(memo?.kind ?? null);
  const [message, setMessage] = useState<FormState>({});
  const [pending, start] = useTransition();
  const chosen = kind ?? guessMemoKind(label, value);
  const run = (action: () => Promise<FormState>) =>
    start(async () => {
      const result = await action();
      setMessage(result.error ? result : {});
      if (!result.error) onDone();
    });
  return (
    <form
      className="panel flex flex-col gap-2 p-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        run(() => saveMemoAction(tripId, memo?.id ?? null, target, { label, value, kind: chosen }));
      }}>
      {memo === null && choice !== undefined && onTarget !== undefined && (
        <div className="flex flex-wrap gap-1">
          <button type="button" className="toggle-chip" aria-pressed={!("placeRef" in target)} onClick={() => onTarget(choice.item)}>
            do punktu
          </button>
          <button type="button" className="toggle-chip" aria-pressed={"placeRef" in target} onClick={() => onTarget(choice.place)}>
            do miejsca{choice.placeName ? ` „${choice.placeName}”` : ""}
          </button>
        </div>
      )}
      {memo === null && (
        <div className="flex flex-wrap gap-1">
          {MEMO_SUGGESTIONS.map((each) => (
            <button
              key={each.label}
              type="button"
              className="toggle-chip"
              aria-pressed={label === each.label}
              onClick={() => {
                setLabel(each.label);
                setKind(each.kind);
              }}>
              {each.label}
            </button>
          ))}
        </div>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-xs text-zinc-500">Etykieta</span>
        <input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={MEMO_LABEL_MAX} placeholder="np. PIN do drzwi" />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-zinc-500">Treść</span>
        {chosen === "text" || chosen === "address" ? (
          <textarea value={value} onChange={(event) => setValue(event.target.value)} maxLength={MEMO_VALUE_MAX} rows={3} required />
        ) : (
          <input value={value} onChange={(event) => setValue(event.target.value)} maxLength={MEMO_VALUE_MAX} inputMode={chosen === "phone" ? "tel" : "text"} autoComplete="off" required />
        )}
      </label>
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs text-zinc-500">Rodzaj:</span>
        {MEMO_KINDS.map((each) => (
          <button key={each} type="button" className="toggle-chip" aria-pressed={chosen === each} onClick={() => setKind(each)}>
            {MEMO_KIND[each]}
          </button>
        ))}
      </div>
      {message.error && <p className="msg-error">{message.error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} className="btn-primary btn-sm">
          Zapisz
        </button>
        <button type="button" disabled={pending} onClick={onDone} className="btn-secondary btn-sm">
          Anuluj
        </button>
        {memo !== null && (
          <button type="button" disabled={pending} onClick={() => window.confirm("Usunąć ten dopisek?") && run(() => removeMemoAction(tripId, memo.id))} className="btn-mini btn-mini-danger">
            usuń
          </button>
        )}
      </div>
    </form>
  );
}
