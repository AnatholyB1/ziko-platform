import { describe, it, expect } from 'vitest';
import type { AIConversation } from './aiConversations';
import {
  conversationCountLabel,
  conversationTitle,
  dateGroupOf,
  filterConversations,
  firstName,
  formatHeaderDate,
  formatWhen,
  groupConversations,
  initials,
  matchesGeneral,
  pickConversationToAutoOpen,
  searchAthletes,
} from './aiConversationsView';

// Mardi 22 décembre 2026, 12:00 (heure locale)
const NOW = new Date(2026, 11, 22, 12, 0, 0);
const iso = (y: number, m: number, d: number, h = 9, min = 0) => new Date(y, m - 1, d, h, min).toISOString();

function conv(id: string, updated_at: string, client_id: string | null = null, extra: Partial<AIConversation> = {}): AIConversation {
  return {
    id,
    title: `Titre ${id}`,
    client_id,
    client_name: client_id ? `Athlète ${client_id}` : null,
    created_at: updated_at,
    updated_at,
    message_count: 2,
    excerpt: 'Extrait',
    ...extra,
  };
}

const LIST = [
  conv('c1', iso(2026, 12, 22, 6, 45), 'axelle'),
  conv('c2', iso(2026, 12, 22, 6, 39)),
  conv('c3', iso(2026, 12, 21, 18, 0), 'julien'),
  conv('c4', iso(2026, 12, 16, 10, 0)),
  conv('c5', iso(2026, 12, 12, 10, 0), 'sarah'),
  conv('c6', iso(2025, 5, 24, 10, 0)),
];

describe('dateGroupOf', () => {
  it('classe aujourd\'hui, cette semaine, plus ancien', () => {
    expect(dateGroupOf(iso(2026, 12, 22, 0, 1), NOW)).toBe('today');
    expect(dateGroupOf(iso(2026, 12, 21, 23, 59), NOW)).toBe('week');
    expect(dateGroupOf(iso(2026, 12, 16, 10), NOW)).toBe('week');
    expect(dateGroupOf(iso(2026, 12, 15, 10), NOW)).toBe('older');
  });
});

describe('groupConversations', () => {
  it('regroupe dans l\'ordre et omet les groupes vides', () => {
    const groups = groupConversations(LIST, NOW);
    expect(groups.map((g) => g.label)).toEqual(["Aujourd'hui", 'Cette semaine', 'Plus ancien']);
    expect(groups[0].items.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(groups[1].items.map((c) => c.id)).toEqual(['c3', 'c4']);
    expect(groups[2].items.map((c) => c.id)).toEqual(['c5', 'c6']);
    expect(groupConversations([LIST[0]], NOW).map((g) => g.key)).toEqual(['today']);
    expect(groupConversations([], NOW)).toEqual([]);
  });
});

describe('filterConversations', () => {
  it('filtre par périmètre', () => {
    expect(filterConversations(LIST, { kind: 'all' })).toHaveLength(6);
    expect(filterConversations(LIST, { kind: 'general' }).map((c) => c.id)).toEqual(['c2', 'c4', 'c6']);
    expect(filterConversations(LIST, { kind: 'athlete', athleteId: 'julien' }).map((c) => c.id)).toEqual(['c3']);
    expect(filterConversations(LIST, { kind: 'athlete', athleteId: 'hugo' })).toEqual([]);
  });
});

describe('formatWhen / formatHeaderDate', () => {
  it('heure aujourd\'hui, jour de semaine, puis date courte', () => {
    expect(formatWhen(iso(2026, 12, 22, 6, 45), NOW)).toBe('06:45');
    expect(formatWhen(iso(2026, 12, 21, 18), NOW)).toBe('Lun.');
    expect(formatWhen(iso(2026, 12, 12), NOW)).toBe('12 déc.');
    expect(formatWhen(iso(2025, 5, 24), NOW)).toBe('24 mai 2025');
  });
  it('en-tête : « Aujourd\'hui à » pour la journée courante', () => {
    expect(formatHeaderDate(iso(2026, 12, 22, 6, 45), NOW)).toBe("Aujourd'hui à 06:45");
    expect(formatHeaderDate(iso(2026, 12, 12), NOW)).toBe('12 déc.');
  });
});

describe('pickConversationToAutoOpen', () => {
  it('ouvre la plus récente si < 24 h', () => {
    const recent = [conv('a', new Date(NOW.getTime() - 23 * 3600_000).toISOString()), conv('b', iso(2026, 12, 1))];
    expect(pickConversationToAutoOpen(recent, NOW)).toBe('a');
  });
  it('n\'ouvre rien si la plus récente a 24 h ou plus, ou si la liste est vide', () => {
    expect(pickConversationToAutoOpen([conv('a', new Date(NOW.getTime() - 24 * 3600_000).toISOString())], NOW)).toBeNull();
    expect(pickConversationToAutoOpen([], NOW)).toBeNull();
  });
  it('ne dépend pas de l\'ordre de la liste', () => {
    const list = [conv('old', iso(2026, 12, 1)), conv('new', iso(2026, 12, 22, 11))];
    expect(pickConversationToAutoOpen(list, NOW)).toBe('new');
  });
});

describe('athlètes', () => {
  const athletes = [
    { id: '1', name: 'Axelle Charrier' },
    { id: '2', name: 'Hugo Lefèvre' },
  ];
  it('recherche insensible à la casse et aux accents', () => {
    expect(searchAthletes(athletes, 'lefevre').map((a) => a.id)).toEqual(['2']);
    expect(searchAthletes(athletes, '  AXE ').map((a) => a.id)).toEqual(['1']);
    expect(searchAthletes(athletes, '')).toHaveLength(2);
    expect(searchAthletes(athletes, 'zzz')).toEqual([]);
  });
  it('initiales, prénom, libellés', () => {
    expect(initials('Axelle Charrier')).toBe('AC');
    expect(initials('Madonna')).toBe('MA');
    expect(firstName('Hugo Lefèvre')).toBe('Hugo');
    expect(matchesGeneral('gén')).toBe(true);
    expect(matchesGeneral('axe')).toBe(false);
    expect(conversationCountLabel(0)).toBe('Aucune conversation');
    expect(conversationCountLabel(1)).toBe('1 conversation');
    expect(conversationCountLabel(3)).toBe('3 conversations');
  });
});

describe('conversationTitle', () => {
  it('prefers the stored title', () => {
    expect(conversationTitle({ title: '  Bilan Axelle ', excerpt: 'bonjour' })).toBe('Bilan Axelle');
  });
  it('falls back to the excerpt, truncated to 60 characters', () => {
    expect(conversationTitle({ title: null, excerpt: 'bonjour' })).toBe('bonjour');
    const long = 'a'.repeat(80);
    expect(conversationTitle({ title: '   ', excerpt: long })).toBe(`${'a'.repeat(59)}…`);
  });
  it('uses the generic label when there is neither title nor excerpt', () => {
    expect(conversationTitle({ title: null })).toBe('Conversation sans titre');
    expect(conversationTitle({ title: null, excerpt: '  ' })).toBe('Conversation sans titre');
  });
});
