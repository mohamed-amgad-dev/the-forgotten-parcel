import { useCallback, useEffect, type RefObject } from 'react';
import { RotateCcw } from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { audioDirector } from '../engine/AudioDirector';
import { useGameStore, useTranslation } from '../store/useGameStore';

interface EpilogueOverlayProps {
  engineRef: RefObject<GameEngine | null>;
}

export function EpilogueOverlay({ engineRef }: EpilogueOverlayProps) {
  const epilogueChoice = useGameStore((s) => s.worldState.epilogueChoice);
  const chooseEpilogue = useGameStore((s) => s.chooseEpilogue);
  const resetGame = useGameStore((s) => s.resetGame);
  const { t } = useTranslation();

  const handleChoose = useCallback(
    (choice: 'take_watch' | 'leave_watch') => {
      if (epilogueChoice !== null) return;
      audioDirector.playUiClick(choice === 'take_watch' ? 'flashlight' : 'door');
      if (choice === 'leave_watch') {
        audioDirector.startWatchTicking(false);
      }
      chooseEpilogue(choice);
    },
    [epilogueChoice, chooseEpilogue],
  );

  // Allow E / R keyboard choices calmly while standing by the window
  useEffect(() => {
    if (epilogueChoice !== null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        handleChoose('take_watch');
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        handleChoose('leave_watch');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [epilogueChoice, handleChoose]);

  const handleReplay = () => {
    audioDirector.startWatchTicking(false);
    engineRef.current?.exitPointerLock();
    resetGame();
  };

  const hasChosen = epilogueChoice !== null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-modal)' as unknown as number,
        backgroundColor: hasChosen
          ? 'rgba(5, 10, 16, 0.96)'
          : 'rgba(5, 10, 16, 0.18)',
        transition: 'background-color 1800ms ease',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: hasChosen ? 'center' : 'flex-end',
        alignItems: 'center',
        padding: '2.2rem clamp(1.25rem, 5vw, 3.5rem)',
      }}
    >
      {!hasChosen ? (
        /* Quiet Window View — Unobstructed upper frame, two understated choices below */
        <div
          className="glass-panel animate-fade-in"
          style={{
            width: 'min(95vw, 680px)',
            padding: '1.35rem 1.5rem',
            borderColor: 'rgba(232, 155, 72, 0.3)',
            display: 'flex',
            flexDirection: 'column',
            gap: '1rem',
            textAlign: 'center',
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: '0.96rem',
              lineHeight: 1.7,
              color: 'var(--text-primary)',
            }}
          >
            {t('epilogue.windowSubtitle')}
          </p>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '0.7rem',
            }}
          >
            <button
              type="button"
              data-testid="epilogue-take-watch"
              onClick={() => handleChoose('take_watch')}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.6rem',
                padding: '0.82rem 1rem',
                borderRadius: 'var(--radius-md)',
                background: 'rgba(232, 155, 72, 0.14)',
                border: '1px solid rgba(232, 155, 72, 0.42)',
                color: 'var(--text-primary)',
                fontSize: '0.88rem',
                lineHeight: 1.45,
              }}
            >
              <span className="kbd-badge">E</span>
              <span>{t('epilogue.choiceTakeWatch')}</span>
            </button>

            <button
              type="button"
              data-testid="epilogue-leave-watch"
              onClick={() => handleChoose('leave_watch')}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.6rem',
                padding: '0.82rem 1rem',
                borderRadius: 'var(--radius-md)',
                background: 'rgba(16, 28, 42, 0.8)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
                fontSize: '0.88rem',
                lineHeight: 1.45,
              }}
            >
              <span className="kbd-badge">R</span>
              <span>{t('epilogue.choiceLeaveWatch')}</span>
            </button>
          </div>
        </div>
      ) : (
        /* Silent Fade to Midnight Darkness — One quiet line, zero melodrama */
        <div
          className="animate-fade-in"
          style={{
            maxWidth: '540px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '1.6rem',
          }}
        >
          <p
            style={{
              margin: 0,
              whiteSpace: 'pre-line',
              fontSize: '1.08rem',
              lineHeight: 1.9,
              color: 'var(--text-primary)',
              fontWeight: 400,
            }}
          >
            {epilogueChoice === 'take_watch'
              ? t('epilogue.endTakeWatch')
              : t('epilogue.endLeaveWatch')}
          </p>

          <div
            style={{
              fontSize: '0.82rem',
              color: 'var(--text-muted)',
              letterSpacing: '0.04em',
            }}
          >
            {t('epilogue.creditsLine')}
          </div>

          <button
            type="button"
            onClick={handleReplay}
            style={{
              marginTop: '0.4rem',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              padding: '0.55rem 1.15rem',
              fontSize: '0.84rem',
              borderRadius: 'var(--radius-md)',
              background: 'transparent',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <RotateCcw size={14} />
            <span>{t('app.replay')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
