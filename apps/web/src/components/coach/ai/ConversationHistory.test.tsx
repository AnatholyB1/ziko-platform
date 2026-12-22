import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConversationHistory } from './ConversationHistory';
import type { AIConversation } from '@/lib/coach/aiConversations';

afterEach(cleanup);

const NOW = new Date(2026, 11, 22, 12, 0, 0);
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

const CONVS: AIConversation[] = [
  { id: 'c1', title: "Programme d'Axelle", client_id: 'axelle', client_name: 'Axelle Charrier', created_at: at(22, 6), updated_at: at(22, 6, 45), message_count: 6, excerpt: 'Reprise en force' },
  { id: 'c2', title: 'Alertes de la semaine', client_id: null, client_name: null, created_at: at(22, 6), updated_at: at(22, 6, 39), message_count: 4, excerpt: 'Qui demande mon attention ?' },
  { id: 'c3', title: 'Push/Pull pour Julien', client_id: 'julien', client_name: 'Julien Martin', created_at: at(21, 9), updated_at: at(21, 9), message_count: 8, excerpt: 'Adapte le programme' },
  { id: 'c5', title: 'Bilan de novembre', client_id: 'sarah', client_name: 'Sarah Benali', created_at: at(12, 9), updated_at: at(12, 9), message_count: 6, excerpt: 'Bilan du mois' },
];
const COUNTS = { all: 4, general: 1, by_client: { axelle: 1, julien: 1, sarah: 1 } };
const ATHLETES = [
  { id: 'axelle', name: 'Axelle Charrier' },
  { id: 'julien', name: 'Julien Martin' },
  { id: 'sarah', name: 'Sarah Benali' },
  { id: 'hugo', name: 'Hugo Lefèvre' },
];

function setup(over: Partial<React.ComponentProps<typeof ConversationHistory>> = {}) {
  const props: React.ComponentProps<typeof ConversationHistory> = {
    status: 'ready',
    onRetry: vi.fn(),
    conversations: CONVS,
    counts: COUNTS,
    athletes: ATHLETES,
    activeId: 'c1',
    now: NOW,
    drawerOpen: false,
    onCloseDrawer: vi.fn(),
    onOpen: vi.fn(),
    onNew: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  const user = userEvent.setup();
  render(<ConversationHistory {...props} />);
  return { props, user };
}

describe('ConversationHistory : liste', () => {
  it('groupe par date, affiche compteurs, pastilles avec libellé et conversation courante', () => {
    setup();
    expect(screen.getByRole('heading', { name: "Aujourd'hui" })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Cette semaine' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Plus ancien' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tous\s*4/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /Général\s*1/ })).toBeTruthy();
    const current = screen.getByText("Programme d'Axelle").closest('button')!;
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(within(current).getByText('Axelle Charrier')).toBeTruthy();
    expect(within(screen.getByText('Alertes de la semaine').closest('button')!).getByText('Général')).toBeTruthy();
    expect(screen.getByText('06:45')).toBeTruthy();
  });

  it('ouvre une conversation au clic', () => {
    const { props } = setup();
    fireEvent.click(screen.getByText('Bilan de novembre'));
    expect(props.onOpen).toHaveBeenCalledWith('c5');
  });

  it('filtre Général puis Tous', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /Général\s*1/ }));
    expect(screen.queryByText("Programme d'Axelle")).toBeNull();
    expect(screen.getByText('Alertes de la semaine')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tous/ }));
    expect(screen.getByText("Programme d'Axelle")).toBeTruthy();
  });

  it('état première visite', () => {
    setup({ conversations: [], counts: { all: 0, general: 0, by_client: {} }, activeId: null });
    expect(screen.getByText("Aucune conversation pour l'instant")).toBeTruthy();
  });

  it('état de chargement et d\'erreur avec réessai', () => {
    const { props } = setup({ status: 'error' });
    fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(props.onRetry).toHaveBeenCalled();
  });
});

describe('ConversationHistory : filtre athlète', () => {
  it('ouvre le sélecteur, recherche, filtre, affiche la puce et la retire', async () => {
    const { user } = setup();
    const trigger = screen.getByRole('button', { name: /Athlète/ });
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const search = screen.getByPlaceholderText('Rechercher un athlète');
    await waitFor(() => expect(document.activeElement).toBe(search));
    await user.type(search, 'lefe');
    expect(screen.getByRole('option', { name: /Hugo Lefèvre/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Axelle/ })).toBeNull();
    await user.clear(search);
    await user.type(search, 'julien');
    await user.click(screen.getByRole('option', { name: /Julien Martin/ }));

    expect(screen.queryByRole('dialog', { name: 'Filtrer par athlète' })).toBeNull();
    expect(screen.queryByText("Programme d'Axelle")).toBeNull();
    expect(screen.getByText('Push/Pull pour Julien')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Athlète/ }).getAttribute('aria-pressed')).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Retirer le filtre Julien Martin' }));
    expect(screen.getByText("Programme d'Axelle")).toBeTruthy();
  });

  it('aucun résultat pour un athlète sans conversation, avec action de création ciblée', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: /Athlète/ }));
    await user.click(screen.getByRole('option', { name: /Hugo Lefèvre/ }));
    expect(screen.getByText('Aucune conversation avec Hugo Lefèvre')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Nouvelle conversation sur Hugo/ }));
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle conversation' });
    expect(within(dialog).getByRole('radio', { name: /Hugo Lefèvre/ }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Commencer avec Hugo' }));
    expect(props.onNew).toHaveBeenCalledWith('hugo');
  });

  it('message quand aucun athlète ne correspond à la recherche', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: /Athlète/ }));
    await user.type(screen.getByPlaceholderText('Rechercher un athlète'), 'zzz');
    expect(screen.getByText(/Aucun athlète ne correspond à « zzz »/)).toBeTruthy();
  });

  it('Échap ferme le sélecteur et rend le focus au bouton', async () => {
    const { user } = setup();
    const trigger = screen.getByRole('button', { name: /Athlète/ });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Filtrer par athlète' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('ConversationHistory : nouvelle conversation', () => {
  it('popover : Général par défaut, choix d\'un athlète, Commencer', async () => {
    const { user, props } = setup();
    const trigger = screen.getByRole('button', { name: 'Nouvelle conversation' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle conversation' });
    const general = within(dialog).getByRole('radio', { name: /Général/ });
    expect(general.getAttribute('aria-checked')).toBe('true');
    await user.click(within(dialog).getByRole('radio', { name: /Sarah Benali/ }));
    expect(general.getAttribute('aria-checked')).toBe('false');
    await user.click(within(dialog).getByRole('button', { name: 'Commencer avec Sarah' }));
    expect(props.onNew).toHaveBeenCalledWith('sarah');
    expect(screen.queryByRole('dialog', { name: 'Nouvelle conversation' })).toBeNull();
  });

  it('Général sans athlète : onNew("general")', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: 'Nouvelle conversation' }));
    await user.click(screen.getByRole('button', { name: 'Commencer' }));
    expect(props.onNew).toHaveBeenCalledWith('general');
  });

  it('Échap ferme le popover et rend le focus', async () => {
    const { user } = setup();
    const trigger = screen.getByRole('button', { name: 'Nouvelle conversation' });
    await user.click(trigger);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByPlaceholderText('Rechercher un athlète')));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('flèches : déplacent et sélectionnent dans le groupe radio', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Nouvelle conversation' }));
    const dialog = screen.getByRole('dialog');
    within(dialog).getByRole('radio', { name: /Général/ }).focus();
    await user.keyboard('{ArrowDown}');
    expect(within(dialog).getByRole('radio', { name: /Axelle/ }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('ConversationHistory : renommer et supprimer', () => {
  it('menu ⋯ au clavier : Renommer, Entrée valide', async () => {
    const { user, props } = setup();
    const kebab = screen.getByRole('button', { name: "Actions pour Alertes de la semaine" });
    kebab.focus();
    await user.keyboard('{Enter}');
    expect(kebab.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu');
    await waitFor(() => expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'Renommer' })));
    await user.keyboard('{Enter}');
    const input = screen.getByLabelText('Nouveau titre') as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe('Alertes de la semaine');
    await user.clear(input);
    await user.type(input, 'Alertes du lundi{Enter}');
    expect(props.onRename).toHaveBeenCalledWith('c2', 'Alertes du lundi');
    expect(screen.queryByLabelText('Nouveau titre')).toBeNull();
  });

  it('renommer : Échap annule, un titre vide n\'appelle pas onRename', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: 'Actions pour Alertes de la semaine' }));
    await user.click(screen.getByRole('menuitem', { name: 'Renommer' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByLabelText('Nouveau titre')).toBeNull();
    expect(props.onRename).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Actions pour Alertes de la semaine' }));
    await user.click(screen.getByRole('menuitem', { name: 'Renommer' }));
    const input = screen.getByLabelText('Nouveau titre');
    await user.clear(input);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(props.onRename).not.toHaveBeenCalled();
  });

  it('suppression : confirmation en ligne, Annuler puis Supprimer', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: 'Actions pour Bilan de novembre' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Confirmer la suppression' });
    expect(within(confirm).getByText(/Les 6 messages seront effacés/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Annuler' })));

    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(props.onDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Actions pour Bilan de novembre' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
    await user.click(screen.getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(props.onDelete).toHaveBeenCalledWith('c5'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('suppression qui échoue : le message d\'erreur reste dans la confirmation', async () => {
    const { user } = setup({ onDelete: vi.fn().mockRejectedValue(new Error('x')) });
    await user.click(screen.getByRole('button', { name: 'Actions pour Bilan de novembre' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
    await user.click(screen.getByRole('button', { name: 'Supprimer' }));
    await screen.findByText('La suppression a échoué. Réessayez.');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('ConversationHistory : tiroir', () => {
  it('classe open + scrim visible quand le tiroir est ouvert ; Échap, croix et scrim ferment', async () => {
    const { user, props } = setup({ drawerOpen: true });
    const aside = screen.getByRole('complementary', { name: 'Historique des conversations' });
    expect(aside.className).toContain('open');
    expect(screen.getByTestId('aih-scrim').className).toContain('show');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: "Fermer l'historique" })));
    await user.keyboard('{Escape}');
    expect(props.onCloseDrawer).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: "Fermer l'historique" }));
    fireEvent.click(screen.getByTestId('aih-scrim'));
    expect(props.onCloseDrawer).toHaveBeenCalledTimes(3);
  });

  it('fermé : pas de classe open', () => {
    setup({ drawerOpen: false });
    expect(screen.getByRole('complementary').className).not.toContain('open');
  });
});
