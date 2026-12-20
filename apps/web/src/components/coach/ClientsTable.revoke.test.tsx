import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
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
