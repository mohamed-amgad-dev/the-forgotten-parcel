import { useEffect, useMemo, useState, type RefObject } from 'react';
import { Globe, Loader2, Users } from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { audioDirector } from '../engine/AudioDirector';
import { coopManager } from '../net/CoopManager';
import { useGameStore, useTranslation } from '../store/useGameStore';
import { CoopLobbyPanel } from './CoopLobbyPanel';

interface TitleScreenProps {
  engineRef: RefObject<GameEngine | null>;
}

export function TitleScreen({ engineRef }: TitleScreenProps) {
  const act = useGameStore((s) => s.worldState.act);
  const shaderCompiled = useGameStore((s) => s.shaderCompiled);
  const sessionMode = useGameStore((s) => s.sessionMeta.mode);
  const enterSquare = useGameStore((s) => s.enterSquare);
  const setLanguage = useGameStore((s) => s.setLanguage);
  const { lang, t } = useTranslation();

  const initialRoomCode = useMemo(() => coopManager.parseRoomCodeFromUrl(), []);
  const [coopExpanded, setCoopExpanded] = useState<boolean>(
    () => Boolean(initialRoomCode) || sessionMode === 'coop',
  );

  useEffect(() => {
    if (sessionMode === 'coop') {
      setCoopExpanded(true);
    }
  }, [sessionMode]);

  const isReady = act !== 'BOOT' && shaderCompiled;

  const handleEnter = () => {
    if (!isReady) return;
    void audioDirector.unlock();
    audioDirector.playUiClick('paper');
    enterSquare();
    engineRef.current?.requestPointerLock();
  };

  const handleToggleCoop = () => {
    audioDirector.playUiClick('paper');
    setCoopExpanded((prev) => !prev);
  };

  const handleToggleLang = () => {
    setLanguage(lang === 'ar' ? 'en' : 'ar');
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-overlay)' as unknown as number,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '1.5rem clamp(1.5rem, 5vw, 4rem)',
        overflowY: 'auto',
        background:
          'radial-gradient(ellipse at 50% 45%, rgba(7, 16, 25, 0.18) 0%, rgba(7, 16, 25, 0.72) 100%)',
      }}
    >
      {/* Top bar: Language toggle */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'center',
        }}
      >
        <button
          type="button"
          data-testid="lang-toggle-btn"
          onClick={handleToggleLang}
          className="glass-panel"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.45rem 0.9rem',
            fontSize: '0.84rem',
            color: 'var(--text-primary)',
            borderColor: 'rgba(232, 155, 72, 0.32)',
            borderRadius: '999px',
            transition: 'border-color 160ms ease, background 160ms ease',
          }}
        >
          <Globe size={15} color="var(--amber-sodium)" />
          <span>{t('app.languageToggle')}</span>
        </button>
      </div>

      {/* Center hero over live misty square */}
      <div
        className="animate-fade-in"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: '1.1rem',
          maxWidth: '580px',
          margin: '0 auto',
        }}
      >
        <div
          className="mono"
          style={{
            fontSize: '0.78rem',
            letterSpacing: '0.16em',
            color: 'var(--amber-sodium)',
            opacity: 0.9,
          }}
        >
          EG-419-08 · 14/11/2019
        </div>

        <h1
          style={{
            margin: 0,
            fontSize: 'clamp(2.3rem, 5.2vw, 3.8rem)',
            fontWeight: 700,
            lineHeight: 1.18,
            color: 'var(--text-primary)',
            textShadow: '0 8px 32px rgba(0, 0, 0, 0.75)',
          }}
        >
          {t('app.title')}
        </h1>

        <p
          style={{
            margin: 0,
            fontSize: 'clamp(0.95rem, 1.8vw, 1.12rem)',
            color: 'var(--text-secondary)',
            textShadow: '0 2px 12px rgba(0, 0, 0, 0.85)',
          }}
        >
          {t('app.subtitle')}
        </p>

        <div
          style={{
            marginTop: '1rem',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '0.9rem',
            width: '100%',
          }}
        >
          {!isReady ? (
            <div
              className="glass-panel"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.65rem',
                padding: '0.75rem 1.5rem',
                color: 'var(--text-secondary)',
                fontSize: '0.92rem',
              }}
            >
              <Loader2
                size={17}
                color="var(--amber-sodium)"
                style={{ animation: 'spin 1.1s linear infinite' }}
              />
              <span>{t('app.loadingShaders')}</span>
              <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexWrap: 'wrap',
                  gap: '0.75rem',
                }}
              >
                <button
                  type="button"
                  data-testid="title-enter-btn"
                  onClick={handleEnter}
                  style={{
                    padding: '0.9rem 2.4rem',
                    fontSize: '1.05rem',
                    fontWeight: 600,
                    color: '#130d07',
                    background:
                      'linear-gradient(135deg, var(--warm-apt) 0%, var(--amber-sodium) 100%)',
                    border: '1px solid rgba(255, 224, 178, 0.55)',
                    borderRadius: 'var(--radius-md)',
                    boxShadow:
                      '0 10px 32px rgba(232, 155, 72, 0.28), 0 2px 8px rgba(0,0,0,0.5)',
                    transition: 'transform 140ms ease, box-shadow 140ms ease',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.transform = 'translateY(-1px)';
                    e.currentTarget.style.boxShadow =
                      '0 14px 38px rgba(232, 155, 72, 0.4), 0 4px 12px rgba(0,0,0,0.6)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.transform = 'translateY(0)';
                    e.currentTarget.style.boxShadow =
                      '0 10px 32px rgba(232, 155, 72, 0.28), 0 2px 8px rgba(0,0,0,0.5)';
                  }}
                >
                  {t('app.enterSquare')}
                </button>

                <button
                  type="button"
                  data-testid="title-coop-btn"
                  onClick={handleToggleCoop}
                  className="glass-panel"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    padding: '0.88rem 1.35rem',
                    fontSize: '0.95rem',
                    fontWeight: 500,
                    color: coopExpanded ? 'var(--warm-apt)' : 'var(--text-primary)',
                    borderColor: coopExpanded
                      ? 'rgba(232, 155, 72, 0.55)'
                      : 'rgba(234, 228, 216, 0.2)',
                    borderRadius: 'var(--radius-md)',
                    transition: 'border-color 140ms ease, color 140ms ease',
                  }}
                >
                  <Users size={16} color="var(--amber-sodium)" />
                  <span>{t('coop.playCoop')}</span>
                </button>
              </div>

              {coopExpanded && (
                <CoopLobbyPanel
                  context="title"
                  initialRoomCode={initialRoomCode}
                  onEnterSquare={handleEnter}
                />
              )}
            </>
          )}
        </div>
      </div>

      {/* Footer quiet controls brief */}
      <div
        style={{
          textAlign: 'center',
          fontSize: '0.78rem',
          color: 'var(--text-muted)',
          letterSpacing: '0.02em',
        }}
      >
        {t('hud.controlsBrief')}
      </div>
    </div>
  );
}
