import React, { useEffect, useRef, useState } from 'react';
import { X, CheckCircle2, AlertTriangle, AlertCircle, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';

const KIND = {
  success: { Icon: CheckCircle2, color: 'text-success', label: 'Success' },
  info: { Icon: Info, color: 'text-info', label: 'Info' },
  warning: { Icon: AlertTriangle, color: 'text-warning', label: 'Warning' },
  error: { Icon: AlertCircle, color: 'text-danger', label: 'Error' },
};

export default function ToastNotification({ toasts, removeToast }) {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 left-4 sm:left-auto z-50 flex flex-col gap-2 sm:w-[360px] pointer-events-none">
      {toasts.slice(0, 3).map((toast) => (
        <ToastItem
          key={toast.id}
          toast={toast}
          onClose={() => removeToast(toast.id)}
        />
      ))}
    </div>
  );
}

// How long the exit plays before the toast is removed (--duration-fast).
const EXIT_MS = 120;

function ToastItem({ toast, onClose }) {
  const { type, message, duration = 5000 } = toast;
  const [leaving, setLeaving] = useState(false);
  const [paused, setPaused] = useState(false);

  // The caller hands a fresh onClose on every render of the portal; keeping it
  // in a ref stops each of those renders from restarting the countdown.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  // Countdown that pauses while the toast is hovered or focused, so someone
  // reading it (or reaching for Dismiss) does not lose it mid-sentence.
  const remaining = useRef(duration);
  useEffect(() => {
    if (paused || leaving) return undefined;
    const started = Date.now();
    const t = setTimeout(() => setLeaving(true), remaining.current);
    return () => {
      clearTimeout(t);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [paused, leaving]);

  useEffect(() => {
    if (!leaving) return undefined;
    const t = setTimeout(() => onCloseRef.current(), EXIT_MS);
    return () => clearTimeout(t);
  }, [leaving]);

  const { Icon, color, label } = KIND[type] || KIND.info;

  return (
    <div
      role="alert"
      data-leaving={leaving ? '' : undefined}
      aria-hidden={leaving || undefined}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setPaused(false); }}
      className="toast pointer-events-auto relative flex items-start gap-2.5 overflow-hidden rounded-lg border border-border bg-surface py-3 pl-3.5 pr-2 text-sm text-fg shadow-popover"
    >
      <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} strokeWidth={1.5} aria-hidden="true" />
      <p className="flex-1 min-w-0">
        <span className="sr-only">{label}: </span>
        {message}
      </p>
      <Button variant="ghost" size="icon-sm" onClick={() => setLeaving(true)} aria-label="Dismiss" className="-my-1">
        <X strokeWidth={1.5} />
      </Button>
      {/* Time left, as a hairline that shrinks; it stops while paused. */}
      <span
        aria-hidden="true"
        className={`toast-timer ${color}`}
        style={{ animationDuration: `${duration}ms`, animationPlayState: paused || leaving ? 'paused' : 'running' }}
      />
    </div>
  );
}
