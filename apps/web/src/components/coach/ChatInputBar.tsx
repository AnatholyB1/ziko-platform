'use client';

import { useRef } from 'react';
import gsap from 'gsap';
import { useReducedMotion } from 'framer-motion';
import { IoInformationCircleOutline, IoSendOutline } from 'react-icons/io5';
import type { ReactNode } from 'react';

interface ChatInputBarProps {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (msg: string) => void;
  disabled: boolean;
  /** `history` : barre de la page IA Coach avec historique (styles `.aih`). */
  variant?: 'default' | 'history';
  placeholder?: string;
  /** Ligne d'aide sous la saisie (variante `history` uniquement). */
  hint?: ReactNode;
}

export function ChatInputBar({
  value,
  onChange,
  onSubmit,
  disabled,
  variant = 'default',
  placeholder = 'Posez une question à votre IA Coach...',
  hint,
}: ChatInputBarProps) {
  const sendBtnRef = useRef<HTMLButtonElement>(null);
  const prefersReducedMotion = useReducedMotion();

  function handleSend() {
    if (!value.trim() || disabled) return;
    if (sendBtnRef.current && !prefersReducedMotion) {
      gsap.to(sendBtnRef.current, {
        scale: 0.94,
        duration: 0.1,
        yoyo: true,
        repeat: 1,
        ease: 'power3.out',
      });
    }
    onSubmit(value.trim());
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (value.trim()) handleSend();
    }
  }

  if (variant === 'history') {
    return (
      <div className="composer">
        <div className="composer-in">
          <label htmlFor="chat-input" className="sr-only">Message à l&apos;IA Coach</label>
          <textarea
            id="chat-input"
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={disabled}
          />
          <button
            ref={sendBtnRef}
            type="button"
            className="send"
            aria-label="Envoyer"
            onClick={handleSend}
            disabled={disabled || !value.trim()}
          >
            <IoSendOutline size={18} aria-hidden="true" />
          </button>
        </div>
        {hint ? (
          <div className="hint">
            <IoInformationCircleOutline size={14} className="aih-ico" aria-hidden="true" />
            <span>{hint}</span>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="px-6 py-4">
      <div className="flex items-end gap-2">
        <label htmlFor="chat-input" className="sr-only">Message à l&apos;IA Coach</label>
        <textarea
          id="chat-input"
          className="flex-1 bg-background border border-border rounded-lg px-4 py-2 text-sm text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary resize-none min-h-[44px] max-h-[120px]"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          disabled={disabled}
        />
        <button
          ref={sendBtnRef}
          aria-label="Envoyer"
          onClick={handleSend}
          disabled={disabled || !value.trim()}
          className="ml-3 w-10 h-10 rounded-lg flex items-center justify-center bg-primary hover:opacity-90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
        >
          <IoSendOutline size={18} color="#FFFFFF" />
        </button>
      </div>
      <div className="mt-2 flex items-center gap-1 text-xs text-muted">
        <span>Entrée pour envoyer · Maj+Entrée pour nouvelle ligne</span>
      </div>
    </div>
  );
}
