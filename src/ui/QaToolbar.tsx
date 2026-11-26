import { useMemo, type RefObject } from 'react';
import type { GameEngine } from '../engine/GameEngine';
import { coopManager } from '../net/CoopManager';
import { useGameStore, useTranslation } from '../store/useGameStore';
import type { QaViewpointId } from '../types/game';

interface QaToolbarProps {
  engineRef: RefObject<GameEngine | null>;
}

const VIEWPOINTS: { id: QaViewpointId; shortLabel: string }[] = [
  { id: 'plaza_scooter', shortLabel: 'N1' },
  { id: 'cafe_facade', shortLabel: 'N2' },
  { id: 'building14_window', shortLabel: 'N3' },
  { id: 'apartment_radio', shortLabel: 'N4' },
  { id: 'study_desk', shortLabel: 'N5' },
];

export function QaToolbar({ engineRef }: QaToolbarProps) {
  const isQaMode = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('qa') === '1';
  }, []);

  const act = useGameStore((s) => s.worldState.act);
  const enterSquare = useGameStore((s) => s.enterSquare);
  const closeOverlay = useGameStore((s) => s.closeOverlay);
  const discoverClue = useGameStore((s) => s.discoverClue);
  const qaPrepareClimaxState = useGameStore((s) => s.qaPrepareClimaxState);
  const { t } = useTranslation();

  // Strictly 0 DOM nodes in normal play
  if (!isQaMode) return null;

  const ensureInSquare = () => {
    if (act === 'BOOT' || act === 'TITLE') {
      enterSquare();
    }
    closeOverlay();
  };

  const handleTeleport = (viewpoint: QaViewpointId) => {
    ensureInSquare();
    engineRef.current?.teleportToQaViewpoint(viewpoint);
  };

  const handleDiscoverC2 = () => {
    ensureInSquare();
    discoverClue('C2');
  };

  const handlePrepareClimax = () => {
    ensureInSquare();
    qaPrepareClimaxState();
    coopManager.broadcastWorldSnapshot('qa_climax');
    engineRef.current?.teleportToQaViewpoint('study_desk');
  };

  const isTitlePhase = act === 'TITLE' || act === 'BOOT';

  return (
    <div
      data-testid="qa-toolbar"
      style={{
        position: 'fixed',
        top: isTitlePhase ? '1rem' : '4.15rem',
        left: isTitlePhase ? '1.15rem' : '50%',
        transform: isTitlePhase ? 'none' : 'translateX(-50%)',
        zIndex: 75,
        pointerEvents: 'auto',
        display: 'flex',
        alignItems: 'center',
        gap: '0.32rem',
        padding: '0.32rem 0.5rem',
        borderRadius: '999px',
        background: 'rgba(6, 13, 21, 0.88)',
        border: '1px solid rgba(232, 155, 72, 0.4)',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)',
        maxWidth: isTitlePhase ? 'calc(100vw - 10rem)' : '96vw',
        overflowX: 'auto',
      }}
    >
      <span
        className="mono"
        style={{
          fontSize: '0.68rem',
          fontWeight: 700,
          color: 'var(--amber-sodium)',
          paddingInline: '0.35rem',
          whiteSpace: 'nowrap',
        }}
      >
        QA
      </span>

      {VIEWPOINTS.map((vp) => (
        <button
          key={vp.id}
          type="button"
          data-testid={`qa-view-${vp.id}`}
          title={t(`qa.viewpoints.${vp.id}`)}
          onClick={() => handleTeleport(vp.id)}
          style={{
            padding: '0.24rem 0.52rem',
            fontSize: '0.72rem',
            borderRadius: '999px',
            background: 'rgba(16, 28, 42, 0.85)',
            border: '1px solid rgba(234, 228, 216, 0.16)',
            color: 'var(--text-primary)',
            whiteSpace: 'nowrap',
          }}
        >
          <span className="mono" style={{ color: 'var(--warm-apt)' }}>
            {vp.shortLabel}
          </span>{' '}
          <span>{t(`qa.viewpoints.${vp.id}`)}</span>
        </button>
      ))}

      <button
        type="button"
        data-testid="qa-discover-c2"
        onClick={handleDiscoverC2}
        style={{
          padding: '0.24rem 0.55rem',
          fontSize: '0.72rem',
          borderRadius: '999px',
          background: 'rgba(88, 166, 200, 0.16)',
          border: '1px solid rgba(88, 166, 200, 0.42)',
          color: '#9ad0e8',
          whiteSpace: 'nowrap',
        }}
      >
        + C2
      </button>

      <button
        type="button"
        data-testid="qa-prepare-climax"
        title={t('qa.prepareClimax')}
        onClick={handlePrepareClimax}
        style={{
          padding: '0.24rem 0.6rem',
          fontSize: '0.72rem',
          fontWeight: 600,
          borderRadius: '999px',
          background: 'rgba(167, 139, 250, 0.18)',
          border: '1px solid rgba(167, 139, 250, 0.45)',
          color: '#c4b5fd',
          whiteSpace: 'nowrap',
        }}
      >
        Climax
      </button>
    </div>
  );
}
