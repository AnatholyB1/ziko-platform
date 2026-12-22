'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import gsap from 'gsap';
import { useReducedMotion } from 'framer-motion';
import { IoSparklesOutline, IoAlertCircleOutline, IoAdd, IoTimeOutline } from 'react-icons/io5';
import { MessageBubble } from '@/components/coach/MessageBubble';
import { ChatInputBar } from '@/components/coach/ChatInputBar';
import { CreditWidget } from '@/components/coach/CreditWidget';
import { ToolResultCard } from '@/components/coach/ToolResultCard';
import { ConversationHistory, GENERAL_SCOPE } from '@/components/coach/ai/ConversationHistory';
import { ScopePill } from '@/components/coach/ai/ScopePill';
import { StartScreen } from '@/components/coach/ai/StartScreen';
import '@/components/coach/ai/ai-history.css';
import {
  aiConversationsKey,
  aiMessagesKey,
  useAIAthletes,
  useConversationList,
  useDeleteConversation,
  useRenameConversation,
} from '@/hooks/useAIConversations';
import { fetchConversationMessages, AIApiError } from '@/lib/coach/aiConversations';
import {
  conversationTitle,
  firstName,
  formatDayLabel,
  formatHeaderDate,
  pickConversationToAutoOpen,
} from '@/lib/coach/aiConversationsView';

// ─── Types ─────────────────────────────────────────────────────────────────

interface ToolInvocation {
  toolName: string;
  status: 'pending' | 'success' | 'error';
  args?: Record<string, unknown>;
  result?: unknown;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolInvocations?: ToolInvocation[];
}

interface AIChatClientProps {
  userId: string;
}

type LoadState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'error'; notFound: boolean; id: string };

/** Largeur de conteneur (px) sous laquelle l'historique devient un tiroir (cf. maquette). */
const DRAWER_BREAKPOINT = 860;

function genId() {
  return Math.random().toString(36).slice(2, 9);
}

// ─── Component ─────────────────────────────────────────────────────────────

export function AIChatClient({ userId }: AIChatClientProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Périmètre de la conversation en cours : 'general' ou id d'un athlète. Fixé à la création. */
  const [scope, setScope] = useState<string>(GENERAL_SCOPE);
  const [error, setError] = useState<string | null>(null);
  const [load, setLoad] = useState<LoadState>({ kind: 'idle' });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [autoOpenDone, setAutoOpenDone] = useState(false);

  const activeIdRef = useRef<string | null>(null);
  const scopeRef = useRef<string>(GENERAL_SCOPE);
  const abortRef = useRef<AbortController | null>(null);
  const streamTokenRef = useRef(0);
  const loadTokenRef = useRef(0);
  const restoreHistFocus = useRef(false);

  const pageRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLSpanElement>(null);
  const histBtnRef = useRef<HTMLButtonElement>(null);
  const searchParams = useSearchParams();
  const prefersReducedMotion = useReducedMotion();
  const qc = useQueryClient();

  const listQuery = useConversationList(userId);
  const athletesQuery = useAIAthletes(userId);
  const renameMutation = useRenameConversation(userId);
  const deleteMutation = useDeleteConversation(userId);

  const conversations = useMemo(() => listQuery.data?.conversations ?? [], [listQuery.data]);
  const counts = useMemo(() => listQuery.data?.counts ?? { all: 0, general: 0, by_client: {} }, [listQuery.data]);
  const athletes = useMemo(() => athletesQuery.data ?? [], [athletesQuery.data]);
  const now = useMemo(() => new Date(), [listQuery.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const setActive = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
  }, []);
  const setScopeBoth = useCallback((s: string) => {
    scopeRef.current = s;
    setScope(s);
  }, []);

  // ── Largeur de conteneur : tiroir sous 860 px ────────────────────────────
  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const apply = (w: number) => setNarrow(w <= DRAWER_BREAKPOINT);
    apply(el.getBoundingClientRect().width || Number.POSITIVE_INFINITY);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => apply(entries[0].contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!narrow) setDrawerOpen(false);
  }, [narrow]);
  useEffect(() => {
    if (!drawerOpen && restoreHistFocus.current) {
      restoreHistFocus.current = false;
      histBtnRef.current?.focus();
    }
  }, [drawerOpen]);

  const closeDrawer = useCallback(() => {
    restoreHistFocus.current = true;
    setDrawerOpen(false);
  }, []);

  // ── Page entrance animation ──────────────────────────────────────────────
  useEffect(() => {
    if (pageRef.current && !prefersReducedMotion) {
      gsap.from(pageRef.current, { opacity: 0, y: 16, duration: 0.2, ease: 'power2.out' });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Streaming cursor blink ───────────────────────────────────────────────
  useEffect(() => {
    if (isStreaming && cursorRef.current && !prefersReducedMotion) {
      const tween = gsap.to(cursorRef.current, {
        opacity: 0,
        duration: 0.3,
        yoyo: true,
        repeat: -1,
        ease: 'sine.inOut',
      });
      return () => {
        tween.kill();
      };
    }
    if (!isStreaming && cursorRef.current) {
      gsap.killTweensOf(cursorRef.current);
    }
  }, [isStreaming, prefersReducedMotion]);

  // ── Auto-scroll to bottom ────────────────────────────────────────────────
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
  }, [messages, isStreaming, prefersReducedMotion]);

  // ── Annulation du flux en cours (changement de conversation) ─────────────
  const cancelStream = useCallback(() => {
    streamTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
  }, []);

  const refreshList = useCallback(() => {
    void qc.invalidateQueries({ queryKey: aiConversationsKey(userId) });
  }, [qc, userId]);

  // ── streamChat ───────────────────────────────────────────────────────────
  const streamChat = useCallback(async (userMessage: string) => {
    const userMsg: Message = { id: genId(), role: 'user', content: userMessage };

    setMessages((prev) => [...prev, userMsg]);
    setIsStreaming(true);
    setError(null);

    // Placeholder AI message
    const aiId = genId();
    setMessages((prev) => [...prev, { id: aiId, role: 'assistant', content: '' }]);

    // Animate new user bubble
    setTimeout(() => {
      gsap.from(messagesRef.current?.lastElementChild ?? null, {
        opacity: 0,
        y: 12,
        duration: 0.18,
        ease: 'power2.out',
      });
    }, 0);

    const token = ++streamTokenRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const stale = () => token !== streamTokenRef.current;

    const existingId = activeIdRef.current;
    const clientId = !existingId && scopeRef.current !== GENERAL_SCOPE ? scopeRef.current : undefined;

    try {
      const res = await fetch('/api/coach/ai/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          messages: [{ role: 'user', content: userMessage }],
          ...(existingId ? { conversation_id: existingId } : {}),
          ...(clientId ? { client_id: clientId } : {}),
        }),
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (stale()) return;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith('data: ')) continue;

          const raw = line.slice(6);
          if (raw === '[DONE]') {
            setIsStreaming(false);
            continue;
          }

          try {
            const event = JSON.parse(raw);

            if (event.type === 'meta') {
              setActive(event.conversation_id);
              refreshList();
            } else if (event.type === 'chunk') {
              setMessages((prev) =>
                prev.map((m) => (m.id === aiId ? { ...m, content: m.content + (event.content ?? '') } : m))
              );
            } else if (event.type === 'error') {
              setError(event.error ?? 'Erreur inconnue');
              setIsStreaming(false);
            }
          } catch {
            // Malformed JSON — skip
          }
        }
      }
      if (!stale()) refreshList();
    } catch (err) {
      if (stale() || (err as { name?: string })?.name === 'AbortError') return;
      console.error('[AIChatClient] stream error:', err);
      setError('Erreur de connexion. Réessayez dans un instant.');
      setIsStreaming(false);
      refreshList();
    }
  }, [refreshList, setActive]);

  // ── Deep-link prefill (?template=…) : nouvelle conversation générale ─────
  const hasTemplate = Boolean(searchParams.get('template'));
  useEffect(() => {
    const template = searchParams.get('template');
    const client = searchParams.get('client');
    if (template) {
      const prefill = `Adapte le programme [template: ${template}] pour [client: ${client ?? 'un de mes clients'}]. Analyse ses données récentes et ajuste les volumes si nécessaire.`;
      setInputValue(prefill);
      const timer = setTimeout(() => {
        setInputValue('');
        void streamChat(prefill);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Ouvrir une conversation (charge ses messages) ────────────────────────
  const openConversation = useCallback(
    async (id: string, opts?: { force?: boolean }) => {
      if (id === activeIdRef.current && !opts?.force) {
        setDrawerOpen(false);
        return;
      }
      cancelStream();
      const token = ++loadTokenRef.current;
      const fromList = listQuery.data?.conversations.find((c) => c.id === id);
      setActive(id);
      setScopeBoth(fromList?.client_id ?? GENERAL_SCOPE);
      setMessages([]);
      setError(null);
      setLoad({ kind: 'loading' });
      setDrawerOpen(false);
      if (narrow) setTimeout(() => document.getElementById('chat-input')?.focus(), 0);
      try {
        const data = await qc.fetchQuery({
          queryKey: aiMessagesKey(userId, id),
          queryFn: () => fetchConversationMessages(id),
          staleTime: 0,
        });
        if (token !== loadTokenRef.current) return;
        setScopeBoth(data.conversation.client_id ?? GENERAL_SCOPE);
        setMessages(data.messages.map((m) => ({ id: m.id, role: m.role, content: m.content })));
        setLoad({ kind: 'idle' });
      } catch (err) {
        if (token !== loadTokenRef.current) return;
        const notFound = err instanceof AIApiError && err.status === 404;
        setLoad({ kind: 'error', notFound, id });
        if (notFound) refreshList();
      }
    },
    [cancelStream, listQuery.data, narrow, qc, refreshList, setActive, setScopeBoth, userId]
  );

  // ── Ouverture auto de la conversation la plus récente (< 24 h) ───────────
  useEffect(() => {
    if (autoOpenDone || listQuery.isPending) return;
    setAutoOpenDone(true);
    if (hasTemplate || listQuery.isError || activeIdRef.current) return;
    const id = pickConversationToAutoOpen(listQuery.data?.conversations ?? [], new Date());
    if (id) void openConversation(id);
  }, [autoOpenDone, listQuery.isPending, listQuery.isError, listQuery.data, hasTemplate, openConversation]);

  // ── Nouvelle conversation ────────────────────────────────────────────────
  const startNew = useCallback(
    (newScope: string) => {
      cancelStream();
      loadTokenRef.current += 1;
      setActive(null);
      setScopeBoth(newScope);
      setMessages([]);
      setError(null);
      setLoad({ kind: 'idle' });
      setDrawerOpen(false);
      setTimeout(() => document.getElementById('chat-input')?.focus(), 0);
    },
    [cancelStream, setActive, setScopeBoth]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      await deleteMutation.mutateAsync(id);
      if (activeIdRef.current === id) {
        cancelStream();
        loadTokenRef.current += 1;
        setActive(null);
        setScopeBoth(GENERAL_SCOPE);
        setMessages([]);
        setError(null);
        setLoad({ kind: 'idle' });
      }
    },
    [cancelStream, deleteMutation, setActive, setScopeBoth]
  );

  const handleRetry = useCallback(() => {
    const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
    if (lastUserMsg) {
      // Remove any failed assistant message + error
      setMessages((prev) => prev.filter((m) => m.role !== 'assistant' || m.content.length > 0));
      setError(null);
      void streamChat(lastUserMsg.content);
    }
  }, [messages, streamChat]);

  // ── Dérivés d'affichage ──────────────────────────────────────────────────
  const lastMsg = messages[messages.length - 1];
  const isLastMsgStreaming = isStreaming && lastMsg?.role === 'assistant';
  const activeConv = activeId ? conversations.find((c) => c.id === activeId) : undefined;
  const scopeName =
    scope === GENERAL_SCOPE
      ? null
      : (athletes.find((a) => a.id === scope)?.name ?? activeConv?.client_name ?? 'Athlète');
  const placeholder = scopeName
    ? `Posez une question sur ${firstName(scopeName)}...`
    : 'Posez une question à votre IA Coach...';
  const hint = scopeName ? `L'IA lit les séances, mesures et notes de ${scopeName}.` : undefined;
  const messageCount = messages.filter((m) => m.role === 'user' || m.content.length > 0).length;
  const showStart = !activeId && messages.length === 0 && load.kind === 'idle';
  const initialPending = !autoOpenDone && listQuery.isPending && !hasTemplate;
  const historyStatus = listQuery.isPending ? 'loading' : listQuery.isError ? 'error' : 'ready';
  const inertChat = narrow && drawerOpen;

  const histButton = (
    <button
      ref={histBtnRef}
      type="button"
      className="hist-btn"
      aria-expanded={drawerOpen}
      aria-controls="aih-history"
      onClick={() => setDrawerOpen(true)}
    >
      <IoTimeOutline size={18} aria-hidden="true" /> Historique <span className="n">{counts.all}</span>
      <span className="sr-only"> {counts.all > 1 ? 'conversations' : 'conversation'}</span>
    </button>
  );

  return (
    <div ref={pageRef} className="aih chat-page">
      {/* Screen-reader streaming announcement */}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {isStreaming ? 'Génération de la réponse en cours...' : ''}
      </span>

      {/* Header */}
      <header className="topbar" inert={inertChat}>
        <div className="ttl">
          <IoSparklesOutline size={20} color="#FF5C1A" aria-hidden="true" className="aih-ico" />
          <h1>IA Coach</h1>
          <span>Votre assistant coaching</span>
        </div>
        <CreditWidget variant="pill" />
      </header>

      <div className="body">
        <ConversationHistory
          status={historyStatus}
          onRetry={() => void listQuery.refetch()}
          conversations={conversations}
          counts={counts}
          athletes={athletes}
          activeId={activeId}
          now={now}
          drawerOpen={drawerOpen}
          onCloseDrawer={closeDrawer}
          onOpen={(id) => void openConversation(id)}
          onNew={startNew}
          onRename={(id, title) => renameMutation.mutate({ id, title })}
          onDelete={handleDelete}
        />

        <section className="chat" aria-label="Conversation" inert={inertChat}>
          {/* En-tête du chat */}
          <div className="c-head">
            {histButton}
            <div className="info">
              {showStart || initialPending ? (
                <h2>Nouvelle conversation</h2>
              ) : (
                <>
                  <h2>{activeConv ? conversationTitle(activeConv) : 'Nouvelle conversation'}</h2>
                  <div className="meta">
                    <ScopePill name={scopeName} big />
                    <span>
                      {messageCount} message{messageCount > 1 ? 's' : ''}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatHeaderDate(activeConv?.updated_at ?? now.toISOString(), now)}</span>
                  </div>
                </>
              )}
            </div>
            {!showStart && !initialPending ? (
              <button
                type="button"
                className="icon-btn"
                aria-label="Nouvelle conversation"
                title="Nouvelle conversation"
                onClick={() => startNew(GENERAL_SCOPE)}
              >
                <IoAdd size={18} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {/* Messages area */}
          <div className="msgs">
            {initialPending || load.kind === 'loading' ? (
              <div className="msg-state" role="status">Chargement de la conversation...</div>
            ) : load.kind === 'error' ? (
              <div className="msg-state" role="alert">
                <IoAlertCircleOutline size={20} className="text-danger" aria-hidden="true" />
                <span>
                  {load.notFound
                    ? "Cette conversation n'existe plus."
                    : 'Impossible de charger cette conversation.'}
                </span>
                {load.notFound ? (
                  <button type="button" className="btn-ghost" onClick={() => startNew(GENERAL_SCOPE)}>
                    Nouvelle conversation
                  </button>
                ) : (
                  <button type="button" className="btn-ghost" onClick={() => void openConversation(load.id, { force: true })}>
                    Réessayer
                  </button>
                )}
              </div>
            ) : showStart ? (
              <StartScreen
                scope={scope}
                athletes={athletes}
                onPick={setScopeBoth}
                onSuggestion={(chip) => {
                  setInputValue('');
                  void streamChat(chip);
                }}
              />
            ) : (
              <div className="msgs-in">
                <div ref={messagesRef} className="flex flex-col gap-0">
                  <div className="day">{formatDayLabel(activeConv?.updated_at ?? now.toISOString(), now)}</div>
                  {messages.map((msg) => (
                    <div key={msg.id}>
                      {/* Tool invocation cards (within assistant messages) */}
                      {msg.role === 'assistant' && msg.toolInvocations && msg.toolInvocations.length > 0 && (
                        <div className="mb-1">
                          {msg.toolInvocations.map((inv, i) => (
                            <ToolResultCard
                              key={i}
                              toolName={inv.toolName}
                              status={inv.status}
                              args={inv.args}
                              result={inv.result}
                            />
                          ))}
                        </div>
                      )}
                      <MessageBubble message={msg} />
                      {/* Streaming indicator on last assistant message */}
                      {isLastMsgStreaming && msg.id === lastMsg?.id && (
                        <div className="flex items-center gap-1 ml-11 mb-2">
                          <span ref={cursorRef} className="stream-cursor text-primary font-bold">|</span>
                          <p className="text-xs text-muted">Génération en cours...</p>
                        </div>
                      )}
                    </div>
                  ))}

                  {/* Error state */}
                  {error && (
                    <div className="bg-danger-subtle border border-danger/30 rounded-lg px-4 py-2 flex items-start gap-3 text-sm mt-3 error-card" role="alert">
                      <IoAlertCircleOutline size={16} className="flex-shrink-0 mt-0.5 text-danger" />
                      <span className="text-text flex-1">{error}</span>
                      <button
                        className="text-primary font-semibold underline cursor-pointer ml-auto flex-shrink-0"
                        onClick={handleRetry}
                      >
                        Réessayer
                      </button>
                    </div>
                  )}

                  <div ref={messagesEndRef} />
                </div>
              </div>
            )}
          </div>

          {/* Input bar */}
          <ChatInputBar
            variant="history"
            value={inputValue}
            onChange={setInputValue}
            placeholder={placeholder}
            hint={hint}
            onSubmit={(msg) => {
              setInputValue('');
              void streamChat(msg);
            }}
            disabled={isStreaming || load.kind === 'loading' || load.kind === 'error' || initialPending}
          />
        </section>
      </div>
    </div>
  );
}
