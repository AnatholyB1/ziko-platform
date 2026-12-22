'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IoAdd,
  IoCheckmark,
  IoChevronDown,
  IoClose,
  IoCreateOutline,
  IoEllipsisHorizontal,
  IoSearchOutline,
  IoSparklesOutline,
  IoTrashOutline,
} from 'react-icons/io5';
import type { AIConversation, AIConversationCounts, CoachAthlete } from '@/lib/coach/aiConversations';
import {
  conversationTitle,
  filterConversations,
  firstName,
  formatWhen,
  groupConversations,
  initials,
  matchesGeneral,
  type HistoryFilter,
} from '@/lib/coach/aiConversationsView';
import { AthleteOptions, navKeyDown } from './AthleteOptions';
import { ScopePill } from './ScopePill';

export const GENERAL_SCOPE = 'general';

interface Props {
  status: 'loading' | 'error' | 'ready';
  onRetry: () => void;
  conversations: AIConversation[];
  counts: AIConversationCounts;
  athletes: CoachAthlete[];
  activeId: string | null;
  now: Date;
  /** Tiroir (largeur de conteneur <= 860 px) : ouvert ou non. */
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  onOpen: (id: string) => void;
  /** `general` ou un id d'athlète. */
  onNew: (scope: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => Promise<void>;
}

type FocusTarget = string; // sélecteur CSS à focaliser après le prochain rendu

export function ConversationHistory(props: Props) {
  const {
    status, onRetry, conversations, counts, athletes, activeId, now,
    drawerOpen, onCloseDrawer, onOpen, onNew, onRename, onDelete,
  } = props;

  const rootRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef<FocusTarget | null>(null);

  const [filter, setFilter] = useState<HistoryFilter>({ kind: 'all' });
  const [newOpen, setNewOpen] = useState(false);
  const [newScope, setNewScope] = useState<string>(GENERAL_SCOPE);
  const [newQuery, setNewQuery] = useState('');
  const [athOpen, setAthOpen] = useState(false);
  const [athQuery, setAthQuery] = useState('');
  const [menuId, setMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [announce, setAnnounce] = useState('');

  const focusLater = (selector: FocusTarget) => {
    pendingFocus.current = selector;
  };
  useEffect(() => {
    const sel = pendingFocus.current;
    if (!sel) return;
    pendingFocus.current = null;
    rootRef.current?.querySelector<HTMLElement>(sel)?.focus();
  });

  const total = counts.all;
  const countForAthlete = useCallback((id: string) => counts.by_client[id] ?? 0, [counts.by_client]);
  const selectedAthlete = filter.kind === 'athlete' ? filter.athleteId : null;
  const selectedAthleteName = useMemo(() => {
    if (!selectedAthlete) return null;
    return (
      athletes.find((a) => a.id === selectedAthlete)?.name ??
      conversations.find((c) => c.client_id === selectedAthlete)?.client_name ??
      'Athlète'
    );
  }, [selectedAthlete, athletes, conversations]);

  const list = useMemo(() => filterConversations(conversations, filter), [conversations, filter]);
  const groups = useMemo(() => groupConversations(list, now), [list, now]);

  const closeLayers = useCallback(() => {
    setMenuId(null);
    setAthOpen(false);
    setNewOpen(false);
  }, []);

  // Échap : ferme la couche la plus haute, puis le tiroir. Clic à l'extérieur : ferme menus et popovers.
  useEffect(() => {
    const anyOpen = Boolean(menuId || athOpen || newOpen || renamingId || confirmId || drawerOpen);
    if (!anyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (menuId) {
        const id = menuId;
        setMenuId(null);
        focusLater(`[data-kebab="${id}"]`);
      } else if (athOpen) {
        setAthOpen(false);
        focusLater('[data-focus="ath-trigger"]');
      } else if (newOpen) {
        setNewOpen(false);
        focusLater('[data-focus="new-trigger"]');
      } else if (renamingId) {
        const id = renamingId;
        setRenamingId(null);
        focusLater(`[data-item="${id}"]`);
      } else if (confirmId) {
        const id = confirmId;
        setConfirmId(null);
        setDeleteError(false);
        focusLater(`[data-kebab="${id}"]`);
      } else if (drawerOpen) {
        onCloseDrawer();
      }
    };
    const onPointer = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || !rootRef.current) return;
      if (t.closest('.pop, .menu, [data-layer-trigger]')) return;
      if (menuId || athOpen || newOpen) closeLayers();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [menuId, athOpen, newOpen, renamingId, confirmId, drawerOpen, onCloseDrawer, closeLayers]);

  // Ouverture du tiroir : le focus va sur le bouton de fermeture.
  useEffect(() => {
    if (drawerOpen) rootRef.current?.querySelector<HTMLElement>('.drawer-close')?.focus();
  }, [drawerOpen]);

  // Focus à l'ouverture des popovers / du renommage / de la confirmation.
  useEffect(() => {
    if (newOpen) rootRef.current?.querySelector<HTMLInputElement>('#aih-newq')?.focus();
  }, [newOpen]);
  useEffect(() => {
    if (athOpen) rootRef.current?.querySelector<HTMLInputElement>('#aih-athq')?.focus();
  }, [athOpen]);
  useEffect(() => {
    if (!renamingId) return;
    const input = rootRef.current?.querySelector<HTMLInputElement>('#aih-rename');
    input?.focus();
    input?.select();
  }, [renamingId]);
  useEffect(() => {
    if (confirmId) rootRef.current?.querySelector<HTMLElement>('[data-focus="del-cancel"]')?.focus();
  }, [confirmId]);

  const toggleNew = () => {
    setAthOpen(false);
    setMenuId(null);
    setNewQuery('');
    setNewScope(GENERAL_SCOPE);
    setNewOpen((o) => !o);
  };
  const toggleAth = () => {
    setNewOpen(false);
    setMenuId(null);
    setAthQuery('');
    setAthOpen((o) => !o);
  };
  const startNew = () => {
    setNewOpen(false);
    onNew(newScope);
  };

  const commitRename = (c: AIConversation) => {
    const v = renameValue.trim();
    setRenamingId(null);
    focusLater(`[data-item="${c.id}"]`);
    if (v && v !== (c.title ?? '')) {
      onRename(c.id, v);
      setAnnounce('Conversation renommée.');
    }
  };

  const confirmDelete = async (c: AIConversation) => {
    setDeleting(true);
    setDeleteError(false);
    try {
      await onDelete(c.id);
      setConfirmId(null);
      setAnnounce('Conversation supprimée.');
      focusLater('[data-focus="new-trigger"]');
    } catch {
      setDeleteError(true);
    } finally {
      setDeleting(false);
    }
  };

  const showGeneral = matchesGeneral(newQuery);
  const newScopeName = newScope === GENERAL_SCOPE ? null : athletes.find((a) => a.id === newScope)?.name ?? null;

  function renderRow(c: AIConversation) {
    const title = conversationTitle(c);
    if (confirmId === c.id) {
      return (
        <div key={c.id} className="confirm" role="alertdialog" aria-label="Confirmer la suppression" aria-describedby={`aih-del-${c.id}`}>
          <p id={`aih-del-${c.id}`}>
            <b>Supprimer « {title} » ?</b>
            <br />
            {c.message_count > 1 ? `Les ${c.message_count} messages seront effacés` : 'Le message sera effacé'}, c&apos;est définitif.
          </p>
          {deleteError ? <p role="alert">La suppression a échoué. Réessayez.</p> : null}
          <div className="row">
            <button
              type="button"
              data-focus="del-cancel"
              onClick={() => {
                setConfirmId(null);
                setDeleteError(false);
                focusLater(`[data-kebab="${c.id}"]`);
              }}
            >
              Annuler
            </button>
            <button type="button" className="del" disabled={deleting} onClick={() => void confirmDelete(c)}>
              Supprimer
            </button>
          </div>
        </div>
      );
    }
    if (renamingId === c.id) {
      return (
        <div key={c.id} className="item-wrap">
          <div className="item" aria-current={activeId === c.id ? 'true' : undefined} style={{ cursor: 'default' }}>
            <span className="rename">
              <input
                id="aih-rename"
                value={renameValue}
                aria-label="Nouveau titre"
                maxLength={100}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitRename(c);
                  }
                }}
              />
              <button type="button" className="mini ok" aria-label="Valider" onClick={() => commitRename(c)}>
                <IoCheckmark size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="mini"
                aria-label="Annuler"
                onClick={() => {
                  setRenamingId(null);
                  focusLater(`[data-item="${c.id}"]`);
                }}
              >
                <IoClose size={14} aria-hidden="true" />
              </button>
            </span>
            <ScopePill name={c.client_id ? (c.client_name ?? 'Athlète') : null} />
          </div>
        </div>
      );
    }
    const menuOpen = menuId === c.id;
    return (
      <div key={c.id} className="item-wrap">
        <button
          type="button"
          className="item"
          data-item={c.id}
          aria-current={activeId === c.id ? 'true' : undefined}
          onClick={() => {
            setMenuId(null);
            onOpen(c.id);
          }}
        >
          <span className="r1">
            <span className="t">{title}</span>
            <span className="when">{formatWhen(c.updated_at, now)}</span>
          </span>
          <span className="ex">{c.excerpt}</span>
          <ScopePill name={c.client_id ? (c.client_name ?? 'Athlète') : null} />
        </button>
        <button
          type="button"
          className="kebab"
          data-kebab={c.id}
          data-layer-trigger
          aria-label={`Actions pour ${title}`}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          onClick={() => {
            setNewOpen(false);
            setAthOpen(false);
            setMenuId(menuOpen ? null : c.id);
          }}
        >
          <IoEllipsisHorizontal size={18} aria-hidden="true" />
        </button>
        {menuOpen ? (
          <MenuList
            onRename={() => {
              setMenuId(null);
              setRenameValue(c.title ?? '');
              setRenamingId(c.id);
            }}
            onDelete={() => {
              setMenuId(null);
              setDeleteError(false);
              setConfirmId(c.id);
            }}
            onTab={() => setMenuId(null)}
          />
        ) : null}
      </div>
    );
  }

  let body: React.ReactNode;
  if (status === 'loading') {
    body = (
      <div aria-busy="true" aria-label="Chargement de l'historique">
        <div className="skel" /><div className="skel" /><div className="skel" />
      </div>
    );
  } else if (status === 'error') {
    body = (
      <div className="empty" role="alert">
        <h4>Historique indisponible</h4>
        <p>Impossible de charger vos conversations.</p>
        <button type="button" className="btn-ghost" onClick={onRetry}>Réessayer</button>
      </div>
    );
  } else if (total === 0 && conversations.length === 0) {
    body = (
      <div className="empty">
        <h4>Aucune conversation pour l&apos;instant</h4>
        <p>Elles apparaîtront ici dès votre premier message, classées par date.</p>
      </div>
    );
  } else if (list.length === 0) {
    const who = selectedAthleteName;
    body = (
      <div className="empty">
        <h4>{who ? `Aucune conversation avec ${who}` : 'Aucune conversation générale'}</h4>
        <p>Démarrez-en une : l&apos;IA aura accès à {who ? 'ses séances, mesures et notes' : 'vos alertes et vos clients'}.</p>
        <button
          type="button"
          className="btn-ghost"
          data-layer-trigger
          onClick={() => {
            setAthOpen(false);
            setNewQuery('');
            setNewScope(selectedAthlete ?? GENERAL_SCOPE);
            setNewOpen(true);
          }}
        >
          <IoAdd size={14} aria-hidden="true" /> Nouvelle conversation{who ? ` sur ${firstName(who)}` : ''}
        </button>
      </div>
    );
  } else {
    body = groups.map((g) => (
      <section key={g.key} aria-labelledby={`aih-grp-${g.key}`}>
        <h2 className="grp" id={`aih-grp-${g.key}`}>{g.label}</h2>
        {g.items.map(renderRow)}
      </section>
    ));
  }

  return (
    <>
      <aside
        ref={rootRef}
        id="aih-history"
        className={`history${drawerOpen ? ' open' : ''}`}
        aria-label="Historique des conversations"
      >
        <button type="button" className="drawer-close" aria-label="Fermer l'historique" onClick={onCloseDrawer}>
          <IoClose size={16} aria-hidden="true" />
        </button>
        <div className="h-top">
          <button
            type="button"
            className="btn-primary"
            data-focus="new-trigger"
            data-layer-trigger
            aria-expanded={newOpen}
            aria-haspopup="dialog"
            aria-controls={newOpen ? 'aih-new-pop' : undefined}
            onClick={toggleNew}
          >
            <IoAdd size={18} aria-hidden="true" /> Nouvelle conversation
          </button>
          <div className="tabs" role="group" aria-label="Filtrer par périmètre">
            <button type="button" className="tab" aria-pressed={filter.kind === 'all'} onClick={() => { setFilter({ kind: 'all' }); closeLayers(); }}>
              Tous <span className="n">{counts.all}</span>
            </button>
            <button type="button" className="tab" aria-pressed={filter.kind === 'general'} onClick={() => { setFilter({ kind: 'general' }); closeLayers(); }}>
              Général <span className="n">{counts.general}</span>
            </button>
            <button
              type="button"
              className="tab"
              data-focus="ath-trigger"
              data-layer-trigger
              aria-pressed={filter.kind === 'athlete'}
              aria-expanded={athOpen}
              aria-haspopup="dialog"
              aria-controls={athOpen ? 'aih-ath-pop' : undefined}
              onClick={toggleAth}
            >
              Athlète <IoChevronDown size={14} aria-hidden="true" />
            </button>
          </div>
          {selectedAthlete && selectedAthleteName ? (
            <div className="chip-active">
              <span className="av" aria-hidden="true">{initials(selectedAthleteName)}</span>
              {selectedAthleteName}
              <button
                type="button"
                aria-label={`Retirer le filtre ${selectedAthleteName}`}
                onClick={() => {
                  setFilter({ kind: 'all' });
                  focusLater('[data-focus="ath-trigger"]');
                }}
              >
                <IoClose size={14} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>

        {newOpen ? (
          <div className="pop" id="aih-new-pop" style={{ top: 68 }} role="dialog" aria-label="Nouvelle conversation">
            <h3>Sur quoi porte cette conversation ?</h3>
            <p className="sub">L&apos;IA charge les données de l&apos;athlète choisi. Le périmètre ne change plus ensuite.</p>
            <label className="search">
              <IoSearchOutline size={16} color="#6B6963" aria-hidden="true" />
              <span className="sr-only">Rechercher un athlète</span>
              <input
                id="aih-newq"
                placeholder="Rechercher un athlète"
                value={newQuery}
                autoComplete="off"
                onChange={(e) => setNewQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    e.currentTarget.closest('.pop')?.querySelector<HTMLElement>('[data-nav]')?.focus();
                  }
                }}
              />
            </label>
            <div className="opts" role="radiogroup" aria-label="Périmètre" onKeyDown={(e) => navKeyDown(e, true)}>
              {showGeneral ? (
                <>
                  <button type="button" className="opt" data-nav role="radio" aria-checked={newScope === GENERAL_SCOPE} onClick={() => setNewScope(GENERAL_SCOPE)}>
                    <span className="ico"><IoSparklesOutline size={14} aria-hidden="true" /></span>
                    <span className="tx"><b>Général</b><small>Alertes, idées, questions transverses</small></span>
                    <span className="tick" aria-hidden="true">{newScope === GENERAL_SCOPE ? <IoCheckmark size={16} /> : null}</span>
                  </button>
                  <div className="sep" />
                </>
              ) : null}
              <AthleteOptions
                mode="radio"
                athletes={athletes}
                query={newQuery}
                selectedId={newScope === GENERAL_SCOPE ? null : newScope}
                countFor={countForAthlete}
                onPick={setNewScope}
              />
            </div>
            <button type="button" className="btn-primary" onClick={startNew}>
              Commencer{newScopeName ? ` avec ${firstName(newScopeName)}` : ''}
            </button>
          </div>
        ) : null}

        {athOpen ? (
          <div className="pop" id="aih-ath-pop" style={{ top: 116 }} role="dialog" aria-label="Filtrer par athlète">
            <label className="search">
              <IoSearchOutline size={16} color="#6B6963" aria-hidden="true" />
              <span className="sr-only">Rechercher un athlète</span>
              <input
                id="aih-athq"
                placeholder="Rechercher un athlète"
                value={athQuery}
                autoComplete="off"
                onChange={(e) => setAthQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    e.currentTarget.closest('.pop')?.querySelector<HTMLElement>('[data-nav]')?.focus();
                  }
                }}
              />
            </label>
            <div className="opts" role="listbox" aria-label="Athlètes" onKeyDown={(e) => navKeyDown(e)}>
              <AthleteOptions
                mode="option"
                athletes={athletes}
                query={athQuery}
                selectedId={selectedAthlete}
                countFor={countForAthlete}
                onPick={(id) => {
                  setFilter({ kind: 'athlete', athleteId: id });
                  setAthOpen(false);
                  focusLater('[data-focus="ath-trigger"]');
                }}
              />
            </div>
          </div>
        ) : null}

        <div className="list" id="aih-list">{body}</div>
        <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      </aside>
      <div className={`scrim${drawerOpen ? ' show' : ''}`} aria-hidden="true" onClick={onCloseDrawer} data-testid="aih-scrim" />
    </>
  );
}

function MenuList({ onRename, onDelete, onTab }: { onRename: () => void; onDelete: () => void; onTab: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, []);
  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      onKeyDown={(e) => {
        if (e.key === 'Tab') {
          onTab();
          return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
          const idx = items.indexOf(document.activeElement as HTMLElement);
          const next = e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
          e.preventDefault();
          items[next]?.focus();
        }
      }}
    >
      <button type="button" role="menuitem" onClick={onRename}>
        <IoCreateOutline size={16} aria-hidden="true" /> Renommer
      </button>
      <button type="button" role="menuitem" className="danger" onClick={onDelete}>
        <IoTrashOutline size={16} aria-hidden="true" /> Supprimer
      </button>
    </div>
  );
}
