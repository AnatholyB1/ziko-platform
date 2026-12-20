import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Profiler } from 'react';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { ClientsTable } from './ClientsTable';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh }),
  usePathname: () => '/fr/coach/clients',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/lib/supabase/client', () => ({
  createClientSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-abc' } } }) },
  }),
}));

const rows = [
  {
    id: 'c1',
    name: 'Clément',
    avatar_url: null,
    last_active: null,
    signal_missed: true,
    signal_stale: true,
    signal_mood: false,
    sessions_this_week: 0,
    habits_pct: null,
  },
];

function renderTable() {
  return render(
    <NextIntlClientProvider locale="fr" messages={{}}>
      <ClientsTable rows={rows} locale="fr" />
    </NextIntlClientProvider>,
  );
}

describe('ClientsTable — retirer un client', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    fetchMock.mockReset();
    push.mockReset();
    refresh.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens the confirmation dialog without crashing', () => {
    renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Retirer Clément' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Retirer ce client ?')).toBeTruthy();
  });

  it('DELETEs the link, closes the dialog and refreshes once COACH is typed', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 } as Response);
    renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Retirer Clément' }));
    fireEvent.change(screen.getByRole('textbox', { name: /COACH/i }), { target: { value: 'COACH' } });
    fireEvent.click(screen.getByRole('button', { name: 'Retirer' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toContain('/coach/clients/links/c1');
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
    // The API only accepts a Bearer token: without it the removal always answered 401.
    expect((fetchMock.mock.calls[0][1].headers as Headers).get('Authorization')).toBe('Bearer jwt-abc');
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the dialog open and shows an error when the API fails', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 } as Response);
    renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Retirer Clément' }));
    fireEvent.change(screen.getByRole('textbox', { name: /COACH/i }), { target: { value: 'COACH' } });
    fireEvent.click(screen.getByRole('button', { name: 'Retirer' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('échoué');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});

// Regression: `data` passed to TanStack Table was a new array on every render, so any interaction
// (opening the dialog, typing in the search box, ticking a row) started an endless
// re-render loop that froze the page ("loading infini"). Updates must be flushed inside `act`
// for the loop to show up: if the table never settles, `act` never resolves and the test times out.
describe('ClientsTable — no render loop', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function settle() {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }

  function renderProfiled() {
    const counter = { commits: 0 };
    render(
      <Profiler id="clients" onRender={() => { counter.commits += 1; }}>
        <NextIntlClientProvider locale="fr" messages={{}}>
          <ClientsTable rows={rows} locale="fr" />
        </NextIntlClientProvider>
      </Profiler>,
    );
    return counter;
  }

  it('settles after opening the revoke dialog', async () => {
    const counter = renderProfiled();
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retirer Clément' }));
    });
    await settle();
    const afterSettle = counter.commits;
    await settle();
    expect(counter.commits).toBe(afterSettle);
    expect(counter.commits).toBeLessThan(15);
  });

  it('settles after typing in the search box', async () => {
    const counter = renderProfiled();
    await settle();
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Rechercher un client/i), { target: { value: 'clé' } });
    });
    await settle();
    const afterSettle = counter.commits;
    await settle();
    expect(counter.commits).toBe(afterSettle);
    expect(counter.commits).toBeLessThan(15);
  });
});
