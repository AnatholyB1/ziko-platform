'use client';

import { IoSparklesOutline } from 'react-icons/io5';
import { initials } from '@/lib/coach/aiConversationsView';

/** Pastille de périmètre : initiales + nom, ou « Général ». Toujours un libellé, jamais la couleur seule. */
export function ScopePill({ name, big = false }: { name: string | null; big?: boolean }) {
  if (name === null) {
    return (
      <span className="scope gen">
        <IoSparklesOutline size={14} className="aih-ico" aria-hidden="true" />
        <span className="nm">Général</span>
      </span>
    );
  }
  return (
    <span className="scope">
      <span className={big ? 'av' : 'av sm'} aria-hidden="true">{initials(name)}</span>
      <span className="nm">{name}</span>
    </span>
  );
}
