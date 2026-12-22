// Logique pure de la colonne d'historique IA Coach (filtrage, regroupement par date, libellés).
import type { AIConversation, CoachAthlete } from './aiConversations';

export type DateGroupKey = 'today' | 'week' | 'older';

export const DATE_GROUP_LABELS: Record<DateGroupKey, string> = {
  today: "Aujourd'hui",
  week: 'Cette semaine',
  older: 'Plus ancien',
};

const GROUP_ORDER: DateGroupKey[] = ['today', 'week', 'older'];
const DAY_MS = 24 * 60 * 60 * 1000;

export type HistoryFilter =
  | { kind: 'all' }
  | { kind: 'general' }
  | { kind: 'athlete'; athleteId: string };

export interface ConversationGroup {
  key: DateGroupKey;
  label: string;
  items: AIConversation[];
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Nombre de jours calendaires (heure locale) entre `iso` et `now`. */
function calendarDaysAgo(iso: string, now: Date): number {
  const diff = startOfDay(now) - startOfDay(new Date(iso));
  return Math.round(diff / DAY_MS);
}

export function dateGroupOf(iso: string, now: Date): DateGroupKey {
  const days = calendarDaysAgo(iso, now);
  if (days <= 0) return 'today';
  if (days < 7) return 'week';
  return 'older';
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** « 06:45 » aujourd'hui, « Lun. » cette semaine, « 12 déc. » ensuite (+ année si différente). */
export function formatWhen(iso: string, now: Date): string {
  const d = new Date(iso);
  const group = dateGroupOf(iso, now);
  if (group === 'today') {
    return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(d);
  }
  if (group === 'week') {
    return capitalize(new Intl.DateTimeFormat('fr-FR', { weekday: 'short' }).format(d));
  }
  const opts: Intl.DateTimeFormatOptions =
    d.getFullYear() === now.getFullYear()
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat('fr-FR', opts).format(d);
}

/** Date de l'en-tête du chat : « Aujourd'hui à 06:45 » ou la date courte. */
export function formatHeaderDate(iso: string, now: Date): string {
  if (dateGroupOf(iso, now) === 'today') return `Aujourd'hui à ${formatWhen(iso, now)}`;
  return formatWhen(iso, now);
}

/** Libellé du séparateur de jour au-dessus des messages. */
export function formatDayLabel(iso: string, now: Date): string {
  return dateGroupOf(iso, now) === 'today' ? "Aujourd'hui" : formatWhen(iso, now);
}

export function filterConversations(list: AIConversation[], filter: HistoryFilter): AIConversation[] {
  switch (filter.kind) {
    case 'all':
      return list;
    case 'general':
      return list.filter((c) => !c.client_id);
    case 'athlete':
      return list.filter((c) => c.client_id === filter.athleteId);
  }
}

/** Regroupe (liste déjà triée par updated_at desc) en Aujourd'hui / Cette semaine / Plus ancien, groupes vides omis. */
export function groupConversations(list: AIConversation[], now: Date): ConversationGroup[] {
  return GROUP_ORDER.map((key) => ({
    key,
    label: DATE_GROUP_LABELS[key],
    items: list.filter((c) => dateGroupOf(c.updated_at, now) === key),
  })).filter((g) => g.items.length > 0);
}

/** Id de la conversation la plus récente si elle a moins de 24 h, sinon null. */
export function pickConversationToAutoOpen(list: AIConversation[], now: Date): string | null {
  if (list.length === 0) return null;
  const latest = list.reduce((a, b) => (new Date(b.updated_at) > new Date(a.updated_at) ? b : a));
  const age = now.getTime() - new Date(latest.updated_at).getTime();
  return age < DAY_MS ? latest.id : null;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0].charAt(0);
  const last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : parts[0].charAt(1);
  return (first + last).toUpperCase();
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function searchAthletes(athletes: CoachAthlete[], query: string): CoachAthlete[] {
  const q = normalize(query.trim());
  if (!q) return athletes;
  return athletes.filter((a) => normalize(a.name).includes(q));
}

export function matchesGeneral(query: string): boolean {
  const q = normalize(query.trim());
  return !q || normalize('Général').includes(q);
}

export function conversationCountLabel(n: number): string {
  if (n <= 0) return 'Aucune conversation';
  return `${n} conversation${n > 1 ? 's' : ''}`;
}

export function conversationTitle(c: { title: string | null; excerpt?: string }): string {
  const fromExcerpt = c.excerpt?.trim();
  return (
    c.title?.trim() ||
    (fromExcerpt ? (fromExcerpt.length > 60 ? `${fromExcerpt.slice(0, 59)}…` : fromExcerpt) : '') ||
    'Conversation sans titre'
  );
}
