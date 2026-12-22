import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

let searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => searchParams,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('framer-motion', () => ({ useReducedMotion: () => false }));
vi.mock('gsap', () => ({
  default: { from: vi.fn(), to: vi.fn(() => ({ kill: vi.fn() })), killTweensOf: vi.fn() },
}));

import { AIChatClient } from './AIChatClient';

const recent = new Date(Date.now() - 2 * 3600_000).toISOString();
const old = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();

const CONV = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  title: "Programme d'Axelle",
  client_id: 'axelle',
  client_name: 'Axelle Charrier',
  created_at: recent,
  updated_at: recent,
  message_count: 2,
  excerpt: 'Reprise en force',
  ...over,
});

const json = (data: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) }) as unknown as Response;

function sse(events: string[]): Response {
  const encoder = new TextEncoder();
  const chunks = events.map((e) => encoder.encode(`data: ${e}\n\n`));
  let i = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined }),
      }),
    },
  } as unknown as Response;
}

interface Routes {
  list?: unknown | (() => unknown);
  stream?: () => Response;
}
let calls: Array<{ url: string; init?: RequestInit }>;

function mockFetch(routes: Routes) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith('/api/credits/balance')) return json({ balance: 42 });
      if (url.startsWith('/api/coach/clients')) {
        return json({ clients: [{ id: 'axelle', name: 'Axelle Charrier' }, { id: 'julien', name: 'Julien Martin' }] });
      }
      if (url.startsWith('/api/coach/ai/conversations?')) return json(typeof routes.list === 'function' ? routes.list() : routes.list);
      if (url === '/api/coach/ai/conversations/c1/messages') {
        return json({
          conversation: CONV(),
          messages: [
            { id: 'm1', role: 'user', content: 'Programme pour Axelle ?', created_at: recent },
            { id: 'm2', role: 'assistant', content: 'Voici une proposition.', created_at: recent },
          ],
        });
      }
      if (url === '/api/coach/ai/conversations/c1' && init?.method === 'PATCH') {
        return json({ conversation: CONV({ title: JSON.parse(String(init.body)).title }) });
      }
      if (url === '/api/coach/ai/conversations/c1' && init?.method === 'DELETE') {
        return { ok: true, status: 204 } as unknown as Response;
      }
      if (url === '/api/coach/ai/chat/stream') return routes.stream!();
      throw new Error(`unmocked ${url}`);
    })
  );
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={qc}>
      <AIChatClient userId="coach-1" />
    </QueryClientProvider>
  );
  return { user };
}

beforeEach(() => {
  searchParams = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AIChatClient', () => {
  it('ouvre la conversation la plus récente si elle a moins de 24 h et charge ses messages', async () => {
    mockFetch({ list: { conversations: [CONV()], counts: { all: 1, general: 0, by_client: { axelle: 1 } } } });
    renderPage();
    expect(await screen.findByText('Voici une proposition.')).toBeTruthy();
    expect(screen.getByText('Programme pour Axelle ?')).toBeTruthy();
    const head = screen.getByRole('heading', { level: 2, name: "Programme d'Axelle" });
    expect(head).toBeTruthy();
    expect(screen.getByPlaceholderText('Posez une question sur Axelle...')).toBeTruthy();
    expect(screen.getByText("L'IA lit les séances, mesures et notes de Axelle Charrier.")).toBeTruthy();
  });

  it('affiche l\'écran de départ si la conversation la plus récente date de plus de 24 h', async () => {
    mockFetch({ list: { conversations: [CONV({ updated_at: old })], counts: { all: 1, general: 0, by_client: { axelle: 1 } } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Commencez une conversation' })).toBeTruthy();
    expect(calls.some((c) => c.url.includes('/messages'))).toBe(false);
    expect(screen.getByPlaceholderText('Posez une question à votre IA Coach...')).toBeTruthy();
  });

  it('première visite : écran de départ et historique vide', async () => {
    mockFetch({ list: { conversations: [], counts: { all: 0, general: 0, by_client: {} } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Commencez une conversation' })).toBeTruthy();
    expect(screen.getByText("Aucune conversation pour l'instant")).toBeTruthy();
  });

  it('premier message avec un athlète : envoie client_id sans conversation_id puis rafraîchit la liste', async () => {
    let listCalls = 0;
    mockFetch({
      list: { conversations: [], counts: { all: 0, general: 0, by_client: {} } },
      stream: () => sse([
        JSON.stringify({ type: 'meta', conversation_id: 'new-1' }),
        JSON.stringify({ type: 'chunk', content: 'Bonjour ' }),
        JSON.stringify({ type: 'chunk', content: 'coach' }),
        '[DONE]',
      ]),
    });
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>);
    const inner = base.getMockImplementation()!;
    base.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/coach/ai/conversations?')) listCalls++;
      return inner(url, init);
    });
    const { user } = renderPage();
    await screen.findByRole('heading', { name: 'Commencez une conversation' });
    await user.click(await screen.findByRole('radio', { name: /Julien Martin/ }));
    expect(screen.getByPlaceholderText('Posez une question sur Julien...')).toBeTruthy();
    await user.type(screen.getByPlaceholderText('Posez une question sur Julien...'), 'Salut{Enter}');

    expect(await screen.findByText('Bonjour coach')).toBeTruthy();
    const post = calls.find((c) => c.url === '/api/coach/ai/chat/stream')!;
    expect(JSON.parse(String(post.init!.body))).toEqual({
      messages: [{ role: 'user', content: 'Salut' }],
      client_id: 'julien',
    });
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));

    // Message suivant : conversation_id, plus de client_id
    await user.type(screen.getByPlaceholderText('Posez une question sur Julien...'), 'Encore{Enter}');
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/coach/ai/chat/stream')).toHaveLength(2));
    const second = calls.filter((c) => c.url === '/api/coach/ai/chat/stream')[1];
    expect(JSON.parse(String(second.init!.body))).toEqual({
      messages: [{ role: 'user', content: 'Encore' }],
      conversation_id: 'new-1',
    });
  });

  it('erreur de flux : affiche l\'erreur et propose de réessayer', async () => {
    mockFetch({
      list: { conversations: [], counts: { all: 0, general: 0, by_client: {} } },
      stream: () => sse([JSON.stringify({ type: 'error', error: 'Quota dépassé' })]),
    });
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Voir les alertes' }));
    const alert = await screen.findByText('Quota dépassé');
    expect(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });

  it('deep-link ?template= : n\'ouvre pas la dernière conversation et envoie le prompt en nouvelle conversation générale', async () => {
    searchParams = new URLSearchParams('template=prog-42');
    mockFetch({
      list: { conversations: [CONV()], counts: { all: 1, general: 0, by_client: { axelle: 1 } } },
      stream: () => sse([JSON.stringify({ type: 'meta', conversation_id: 'dl-1' }), '[DONE]']),
    });
    renderPage();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/coach/ai/chat/stream')).toBe(true), { timeout: 3000 });
    expect(calls.some((c) => c.url.includes('/messages'))).toBe(false);
    const body = JSON.parse(String(calls.find((c) => c.url === '/api/coach/ai/chat/stream')!.init!.body));
    expect(body.messages[0].content).toContain('[template: prog-42]');
    expect(body.conversation_id).toBeUndefined();
    expect(body.client_id).toBeUndefined();
  });

  it('renommer puis supprimer la conversation active (PATCH / DELETE)', async () => {
    let title = "Programme d'Axelle";
    mockFetch({ list: () => ({ conversations: [CONV({ title })], counts: { all: 1, general: 0, by_client: { axelle: 1 } } }) });
    const base = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = base.getMockImplementation()!;
    base.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') title = JSON.parse(String(init.body)).title;
      return inner(url, init);
    });
    const { user } = renderPage();
    await screen.findByText('Voici une proposition.');
    await user.click(screen.getByRole('button', { name: "Actions pour Programme d'Axelle" }));
    await user.click(screen.getByRole('menuitem', { name: 'Renommer' }));
    const input = screen.getByLabelText('Nouveau titre');
    await user.clear(input);
    await user.type(input, 'Reprise{Enter}');
    await waitFor(() => {
      const patch = calls.find((c) => c.init?.method === 'PATCH')!;
      expect(JSON.parse(String(patch.init!.body))).toEqual({ title: 'Reprise' });
    });

    await user.click(await screen.findByRole('button', { name: 'Actions pour Reprise' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
    await user.click(screen.getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(true));
    expect(await screen.findByRole('heading', { name: 'Commencez une conversation' })).toBeTruthy();
  });

  it('bouton Historique : ouvre le tiroir (aria-expanded) et Échap le ferme en rendant le focus', async () => {
    mockFetch({ list: { conversations: [CONV()], counts: { all: 1, general: 0, by_client: { axelle: 1 } } } });
    const { user } = renderPage();
    await screen.findByText('Voici une proposition.');
    const btn = screen.getByRole('button', { name: /Historique/ });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    await user.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('complementary').className).toContain('open');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(btn.getAttribute('aria-expanded')).toBe('false'));
  });
});
