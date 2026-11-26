import { useEffect, useRef, useState } from 'react';
import { GameEngine } from './engine/GameEngine';
import { audioDirector } from './engine/AudioDirector';
import { coopManager } from './net/CoopManager';
import { useGameStore, useTranslation } from './store/useGameStore';
import { TitleScreen } from './ui/TitleScreen';
import { HUD } from './ui/HUD';
import { InspectionOverlay } from './ui/InspectionOverlay';
import { DeductionBoard } from './ui/DeductionBoard';
import { RadioTunerOverlay } from './ui/RadioTunerOverlay';
import { KeypadOverlay } from './ui/KeypadOverlay';
import { PauseMenu } from './ui/PauseMenu';
import { EpilogueOverlay } from './ui/EpilogueOverlay';
import { CoopChatPanel } from './ui/CoopChatPanel';
import { QaToolbar } from './ui/QaToolbar';

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const [initError, setInitError] = useState<string | null>(null);

  // Atomic Zustand selectors (zero 60 FPS re-render contamination)
  const act = useGameStore((s) => s.worldState.act);
  const activeOverlay = useGameStore((s) => s.activeOverlay);
  const toast = useGameStore((s) => s.toastNotification);
  const clearToast = useGameStore((s) => s.clearToast);
  const twistSilenceStartedAt = useGameStore(
    (s) => s.worldState.twistSilenceStartedAt,
  );
  const twistSilenceComplete = useGameStore(
    (s) => s.worldState.twistSilenceComplete,
  );
  const completeTwistSilence = useGameStore((s) => s.completeTwistSilence);
  const { lang, dir, t } = useTranslation();

  // Sync document dir/lang for RTL/LTR seamlessly
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  // Initialize Co-op manager lifecycle cleanly once
  useEffect(() => {
    coopManager.init();
    return () => {
      coopManager.dispose();
    };
  }, []);

  // Mount GameEngine once on the full-viewport canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    const engine = new GameEngine(canvas);
    engineRef.current = engine;

    engine.init().catch((err: unknown) => {
      if (!disposed) {
        const message =
          err instanceof Error ? err.message : 'Failed to initialize WebGL 2';
        setInitError(message);
      }
    });

    return () => {
      disposed = true;
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Auto-dismiss discrete toast notifications
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      clearToast();
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [toast, clearToast]);

  // Guarantee 2.5s TWIST silence completes cleanly regardless of trigger source
  useEffect(() => {
    if (!twistSilenceStartedAt || twistSilenceComplete) return;
    const elapsed = Date.now() - twistSilenceStartedAt;
    const remaining = Math.max(0, 2500 - elapsed);
    const timer = window.setTimeout(() => {
      completeTwistSilence();
      audioDirector.startWatchTicking(true);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [twistSilenceStartedAt, twistSilenceComplete, completeTwistSilence]);

  const isTitlePhase = act === 'BOOT' || act === 'TITLE';

  const toastBorderColor =
    toast?.tone === 'reframe'
      ? 'rgba(167, 139, 250, 0.55)'
      : toast?.tone === 'warning'
        ? 'rgba(217, 83, 79, 0.55)'
        : toast?.tone === 'clue'
          ? 'rgba(232, 155, 72, 0.55)'
          : 'rgba(234, 228, 216, 0.25)';

  return (
    <div
      style={{
        position: 'relative',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        backgroundColor: 'var(--bg-night)',
      }}
    >
      {/* Persistent 60 FPS WebGL 2 Canvas */}
      <canvas
        ref={canvasRef}
        style={{
          position: 'fixed',
          inset: 0,
          width: '100%',
          height: '100%',
          zIndex: 'var(--z-canvas)' as unknown as number,
        }}
      />

      {/* WebGL fallback error state */}
      {initError && (
        <div
          className="glass-panel"
          style={{
            position: 'fixed',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 100,
            padding: '1.5rem 2rem',
            maxWidth: '420px',
            textAlign: 'center',
            borderColor: 'rgba(217, 83, 79, 0.5)',
          }}
        >
          <div
            style={{
              fontWeight: 600,
              marginBottom: '0.5rem',
              color: 'var(--warm-apt)',
            }}
          >
            {t('app.title')}
          </div>
          <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
            {initError}
          </div>
        </div>
      )}

      {/* Title Screen over live misty square */}
      {isTitlePhase && <TitleScreen engineRef={engineRef} />}

      {/* Minimal In-World HUD */}
      {!isTitlePhase && activeOverlay !== 'epilogue' && (
        <HUD engineRef={engineRef} />
      )}

      {/* Atmospheric Co-op Whisper Chat & Quiet Signals */}
      {!isTitlePhase && activeOverlay !== 'epilogue' && (
        <CoopChatPanel engineRef={engineRef} />
      )}

      {/* Fast Dev Visual QA Toolbar (?qa=1 ONLY) */}
      <QaToolbar engineRef={engineRef} />

      {/* Discrete Overlays */}
      {!isTitlePhase &&
        (activeOverlay === 'inspect_parcel' ||
          activeOverlay === 'inspect_doc') && (
          <InspectionOverlay engineRef={engineRef} />
        )}

      {!isTitlePhase && activeOverlay === 'deduction' && (
        <DeductionBoard engineRef={engineRef} />
      )}

      {!isTitlePhase && activeOverlay === 'radio' && (
        <RadioTunerOverlay engineRef={engineRef} />
      )}

      {!isTitlePhase && activeOverlay === 'keypad' && (
        <KeypadOverlay engineRef={engineRef} />
      )}

      {!isTitlePhase && activeOverlay === 'pause' && (
        <PauseMenu engineRef={engineRef} />
      )}

      {!isTitlePhase && activeOverlay === 'epilogue' && (
        <EpilogueOverlay engineRef={engineRef} />
      )}

      {/* Subtle Toast Notifications */}
      {toast && (
        <div
          key={toast.id}
          data-testid="hud-toast"
          className="glass-panel animate-fade-in"
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            top: '1.25rem',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 60,
            padding: '0.65rem 1.15rem',
            borderColor: toastBorderColor,
            maxWidth: 'min(92vw, 460px)',
            pointerEvents: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.2rem',
            textAlign: 'center',
          }}
        >
          {toast.actorName && (
            <span
              style={{
                fontSize: '0.72rem',
                fontWeight: 500,
                color: 'var(--text-secondary)',
                letterSpacing: '0.02em',
              }}
            >
              «{toast.actorName}»
            </span>
          )}
          <span
            style={{
              fontSize: '0.86rem',
              fontWeight: 600,
              color:
                toast.tone === 'warning'
                  ? '#f09591'
                  : toast.tone === 'reframe'
                    ? '#c4b5fd'
                    : 'var(--warm-apt)',
            }}
          >
            {t(toast.titleKey)}
          </span>
          {toast.bodyKey && (
            <span
              style={{
                fontSize: '0.78rem',
                color: 'var(--text-secondary)',
                lineHeight: 1.4,
              }}
            >
              {t(toast.bodyKey)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
