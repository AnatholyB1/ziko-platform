'use client';

import type { KeyboardEvent } from 'react';
import { IoCheckmark } from 'react-icons/io5';
import type { CoachAthlete } from '@/lib/coach/aiConversations';
import { conversationCountLabel, initials, searchAthletes } from '@/lib/coach/aiConversationsView';

/** Flèches haut/bas, Début/Fin entre les éléments [data-nav] du conteneur. `select` active aussi l'élément (radiogroup). */
export function navKeyDown(e: KeyboardEvent<HTMLElement>, select = false) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-nav]'));
  if (items.length === 0) return;
  const idx = items.indexOf(document.activeElement as HTMLElement);
  let next = idx;
  if (e.key === 'ArrowDown') next = idx < 0 ? 0 : Math.min(items.length - 1, idx + 1);
  else if (e.key === 'ArrowUp') next = idx <= 0 ? 0 : idx - 1;
  else if (e.key === 'Home') next = 0;
  else next = items.length - 1;
  e.preventDefault();
  items[next].focus();
  if (select) items[next].click();
}

interface Props {
  athletes: CoachAthlete[];
  query: string;
  selectedId: string | null;
  countFor: (athleteId: string) => number;
  onPick: (athleteId: string) => void;
  /** radio : sélection d'un périmètre ; option : filtre de liste. */
  mode: 'radio' | 'option';
  /** Texte secondaire fixe (écran de départ) à la place du compteur de conversations. */
  subtitle?: string;
}

export function AthleteOptions({ athletes, query, selectedId, countFor, onPick, mode, subtitle }: Props) {
  const rows = searchAthletes(athletes, query);
  if (rows.length === 0) {
    return (
      <div className="none" role="status">
        {athletes.length === 0 ? 'Aucun athlète lié pour le moment.' : `Aucun athlète ne correspond à « ${query} ».`}
      </div>
    );
  }
  return (
    <>
      {rows.map((a) => {
        const selected = selectedId === a.id;
        const aria =
          mode === 'radio' ? { role: 'radio' as const, 'aria-checked': selected } : { role: 'option' as const, 'aria-selected': selected };
        return (
          <button key={a.id} type="button" className="opt" data-nav {...aria} onClick={() => onPick(a.id)}>
            <span className="av lg" aria-hidden="true">{initials(a.name)}</span>
            <span className="tx">
              <b>{a.name}</b>
              <small>{subtitle ?? conversationCountLabel(countFor(a.id))}</small>
            </span>
            <span className="tick" aria-hidden="true">{selected ? <IoCheckmark size={16} /> : null}</span>
          </button>
        );
      })}
    </>
  );
}
