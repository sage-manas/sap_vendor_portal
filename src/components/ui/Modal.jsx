'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from './button';

export default function Modal({ open, onClose, title, children, footer, className = '' }) {
  const panelRef = useRef(null);

  // Focusing the panel belongs to the open/close transition alone — it must
  // not re-run on every render while the modal stays open. `onClose` is
  // typically a fresh inline arrow function from the caller on every one of
  // its own renders (RfqView's closePriceUpdate is one), so a single effect
  // keyed on `[open, onClose]` used to steal focus back to the panel after
  // every keystroke in a field inside the modal — the caller re-renders on
  // its own state change, `onClose`'s reference changes, the effect reruns,
  // and whatever the person was typing into loses focus mid-word. Split in
  // two: this one depends on `open` only, so it fires once per open.
  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  // The escape-key listener does need the current `onClose` in its closure,
  // but re-registering a `keydown` listener on every render has no visible
  // side effect the way re-focusing the panel does — safe to keep this one
  // on the wider dependency array.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Closing plays a short exit before the modal leaves the DOM. For that
  // moment the last open render is kept on screen (callers often clear what
  // the modal shows as they close it), hidden from assistive tech and inert,
  // so it reads as gone the instant `open` turns false.
  const [closing, setClosing] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  const [last, setLast] = useState(null);
  if (open !== wasOpen) {
    setWasOpen(open);
    setClosing(!open);
  }
  if (open && (last?.title !== title || last?.children !== children || last?.footer !== footer || last?.className !== className)) {
    setLast({ title, children, footer, className });
  }
  useEffect(() => {
    if (!closing) return undefined;
    const t = setTimeout(() => { setClosing(false); setLast(null); }, 140); // --duration-fast, plus a frame
    return () => clearTimeout(t);
  }, [closing]);

  if (!open && !(closing && last)) return null;
  const shown = open ? { title, children, footer, className } : last;

  return (
    <div
      className="modal-scrim fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]"
      data-closing={open ? undefined : ''}
      aria-hidden={open ? undefined : true}
      inert={!open}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={shown.title}
        tabIndex={-1}
        className={`modal-panel flex w-full max-w-lg mx-4 max-h-[90dvh] flex-col outline-none rounded-xl border border-border bg-surface shadow-modal overflow-hidden ${shown.className}`}
        onClick={(e) => e.stopPropagation()}
      >
        {shown.title && (
          <div className="flex items-center gap-3 px-5 pt-4 pb-3 shrink-0">
            <h2 className="flex-1 text-lg font-semibold text-fg">{shown.title}</h2>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" className="-mr-1.5">
              <X strokeWidth={1.5} />
            </Button>
          </div>
        )}
        <div className="px-5 pb-5 overflow-y-auto text-sm">{shown.children}</div>
        {shown.footer && <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border shrink-0">{shown.footer}</div>}
      </div>
    </div>
  );
}
