'use client';

import { IoCheckmark, IoSparklesOutline } from 'react-icons/io5';
import type { CoachAthlete } from '@/lib/coach/aiConversations';
import { initials } from '@/lib/coach/aiConversationsView';
import { navKeyDown } from './AthleteOptions';

export const START_SUGGESTIONS = ['Analyser un client', 'Générer un programme', 'Voir les alertes'];
const GENERAL = 'general';
const VISIBLE_ATHLETES = 3;

interface Props {
  scope: string; // 'general' ou id d'athlète
  athletes: CoachAthlete[];
  onPick: (scope: string) => void;
  onSuggestion: (text: string) => void;
}

/** Écran de départ de la zone de chat quand aucune conversation n'est active. */
export function StartScreen({ scope, athletes, onPick, onSuggestion }: Props) {
  const shown = athletes.slice(0, VISIBLE_ATHLETES);
  const picked = athletes.find((a) => a.id === scope);
  if (picked && !shown.some((a) => a.id === picked.id)) shown.push(picked);

  return (
    <div className="start">
      <div>
        <h2>Commencez une conversation</h2>
        <p>Choisissez d&apos;abord ce dont vous voulez parler. Vous pourrez retrouver l&apos;échange dans l&apos;historique.</p>
      </div>
      <div className="opts" role="radiogroup" aria-label="Périmètre" onKeyDown={(e) => navKeyDown(e, true)}>
        <button type="button" className="opt" data-nav role="radio" aria-checked={scope === GENERAL} onClick={() => onPick(GENERAL)}>
          <span className="ico"><IoSparklesOutline size={14} aria-hidden="true" /></span>
          <span className="tx"><b>Général</b><small>Alertes, idées, questions transverses</small></span>
          <span className="tick" aria-hidden="true">{scope === GENERAL ? <IoCheckmark size={16} /> : null}</span>
        </button>
        {shown.map((a) => (
          <button key={a.id} type="button" className="opt" data-nav role="radio" aria-checked={scope === a.id} onClick={() => onPick(a.id)}>
            <span className="av lg" aria-hidden="true">{initials(a.name)}</span>
            <span className="tx"><b>{a.name}</b><small>Séances, mesures et notes de l&apos;athlète</small></span>
            <span className="tick" aria-hidden="true">{scope === a.id ? <IoCheckmark size={16} /> : null}</span>
          </button>
        ))}
      </div>
      <div className="chips">
        {START_SUGGESTIONS.map((chip) => (
          <button key={chip} type="button" className="suggestion-chip" onClick={() => onSuggestion(chip)}>
            {chip}
          </button>
        ))}
      </div>
    </div>
  );
}
