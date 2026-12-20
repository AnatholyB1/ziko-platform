'use client';
import { useState, useEffect, useRef } from 'react';

function useFocusTrap(active: boolean, containerRef: React.RefObject<HTMLElement>) {
  useEffect(() => {
    if (!active || !containerRef.current) return;
    const container = containerRef.current;
    const focusableSelectors = [
      'a[href]', 'button:not([disabled])', 'textarea:not([disabled])',
      'input:not([disabled])', 'select:not([disabled])', '[tabindex]:not([tabindex="-1"])',
    ].join(', ');

    const getFocusable = () => Array.from(container.querySelectorAll<HTMLElement>(focusableSelectors));

    // Focus first focusable element
    const firstFocusable = getFocusable()[0];
    firstFocusable?.focus();

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Tab') return;
      const focusable = getFocusable();
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) { e.preventDefault(); last.focus(); }
      } else {
        if (document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }

    container.addEventListener('keydown', handleKeyDown);
    return () => container.removeEventListener('keydown', handleKeyDown);
  }, [active, containerRef]);
}

// Case-sensitive exact match token required to enable destructive action.
// Same token used by coach (D-13) and athlete (D-18) sides.
const CONFIRM_TOKEN = 'COACH';

export function RevokeConfirmModal({
  open,
  title,
  body,
  confirmLabel,
  confirmCta,
  cancelLabel,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string; // 'Tapez "COACH" pour confirmer'
  confirmCta: string; // "Révoquer" or "Retirer"
  cancelLabel: string;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}) {
  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useFocusTrap(open, dialogRef as React.RefObject<HTMLElement>);

  // Reset state and handle Escape key
  useEffect(() => {
    if (!open) {
      setInput('');
      setSubmitting(false);
      return;
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { onCancel(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;
  // case-sensitive exact match
  const enabled = input === CONFIRM_TOKEN && !submitting;

  return (
    <div
      className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="revoke-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div ref={dialogRef} className="bg-white rounded-2xl p-8 max-w-md w-full border border-border shadow-lg">
        <h2 id="revoke-modal-title" className="text-xl font-bold text-text">
          {title}
        </h2>
        <p className="text-sm font-normal text-muted mt-2">{body}</p>
        <label
          className="block text-sm font-semibold text-text mt-6"
          htmlFor="revoke-confirm-input"
        >
          {confirmLabel}
        </label>
        <input
          id="revoke-confirm-input"
          ref={firstFieldRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={CONFIRM_TOKEN}
          autoComplete="off"
          className="mt-2 w-full rounded-xl border border-border px-4 py-3 text-sm font-normal text-text focus:outline-none focus:ring-2 focus:ring-primary"
        />
        {error && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {error}
          </p>
        )}
        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="border border-border bg-white text-text rounded-xl px-6 py-3 text-sm font-normal hover:bg-background transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            aria-disabled={!enabled}
            disabled={!enabled}
            onClick={async () => {
              setSubmitting(true);
              setError(null);
              try {
                await onConfirm();
              } catch {
                setError("L'action a échoué. Vérifiez votre connexion puis réessayez.");
              } finally {
                setSubmitting(false);
              }
            }}
            className="bg-danger text-white rounded-xl px-6 py-3 text-sm font-bold hover:bg-danger-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {confirmCta}
          </button>
        </div>
      </div>
    </div>
  );
}
