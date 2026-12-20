import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ProgramEditorClient } from './ProgramEditorClient';

// Child panels are irrelevant to the save flow and pull in heavy UI deps.
vi.mock('@/components/coach/WeekAccordion', () => ({ WeekAccordion: () => null }));
vi.mock('@/components/coach/SessionSlideOver', () => ({ SessionSlideOver: () => null }));
vi.mock('@/components/coach/AssignmentModal', () => ({ AssignmentModal: () => null }));
vi.mock('@/components/coach/RevokeConfirmModal', () => ({ RevokeConfirmModal: () => null }));

// Regression: on 2026-12-20 saving a program failed (PUT answered 405 -> browser CORS error) and the
// editor stayed silent, so coaches could not tell their edits were lost.

const program = {
  id: '4c77b96f-b1f5-472d-92ab-f0ddd01aeace',
  name: 'Prime',
  goal: null,
  weeks_data: [],
  updated_at: null,
  created_at: null,
};

function renderEditor() {
  return render(
    <ProgramEditorClient
      program={program}
      clients={[]}
      accessToken="jwt"
      apiUrl="https://api.example.test"
      locale="fr"
    />,
  );
}

function makeDirtyAndSave() {
  fireEvent.change(screen.getByDisplayValue('Prime'), { target: { value: 'Prime v2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sauvegarder' }));
}

describe('ProgramEditorClient save', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('PUTs the program to the API with the bearer token', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 } as Response);
    renderEditor();
    makeDirtyAndSave();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.example.test/coach/programs/${program.id}`);
    expect(init.method).toBe('PUT');
    expect(init.headers.Authorization).toBe('Bearer jwt');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sauvegarder' })).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows an error and keeps the save button when the API answers an error status', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 405 } as Response);
    renderEditor();
    makeDirtyAndSave();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('405');
    expect(alert.textContent).toContain('ne sont pas enregistrées');
    expect(screen.getByRole('button', { name: 'Sauvegarder' })).toBeTruthy();
  });

  it('shows an error when the request itself fails (CORS / network)', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderEditor();
    makeDirtyAndSave();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('injoignable');
    expect(screen.getByRole('button', { name: 'Sauvegarder' })).toBeTruthy();
  });
});
