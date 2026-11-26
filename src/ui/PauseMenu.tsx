import { useCallback, useEffect, useState, type RefObject } from 'react';
import { Globe, Play, SlidersHorizontal, Users, Volume2 } from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { audioDirector } from '../engine/AudioDirector';
import { useGameStore, useTranslation } from '../store/useGameStore';
import { CoopLobbyPanel } from './CoopLobbyPanel';

interface PauseMenuProps {
  engineRef: RefObject<GameEngine | null>;
}

export function PauseMenu({ engineRef }: PauseMenuProps) {
  const settings = useGameStore((s) => s.settings);
  const qualityTier = useGameStore((s) => s.qualityTier);
  const sessionMode = useGameStore((s) => s.sessionMeta.mode);
  const updateSettings = useGameStore((s) => s.updateSettings);
  const setLanguage = useGameStore((s) => s.setLanguage);
  const closeOverlay = useGameStore((s) => s.closeOverlay);
  const { lang, t } = useTranslation();

  const [showSoloCoop, setShowSoloCoop] = useState(false);

  const handleResume = useCallback(() => {
    audioDirector.playUiClick('paper');
    closeOverlay();
    engineRef.current?.requestPointerLock();
  }, [closeOverlay, engineRef]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleResume();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleResume]);

  const qualityLabelKey =
    qualityTier === 'high'
      ? 'settings.qualityHigh'
      : qualityTier === 'medium'
        ? 'settings.qualityMedium'
        : 'settings.qualityLow';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-modal)' as unknown as number,
        backgroundColor: 'rgba(5, 11, 18, 0.78)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem',
      }}
    >
      <div
        className="glass-panel animate-fade-in"
        style={{
          width: 'min(94vw, 460px)',
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: '1.4rem 1.55rem',
          borderColor: 'rgba(232, 155, 72, 0.35)',
          display: 'flex',
          flexDirection: 'column',
          gap: '1rem',
        }}
      >
        {/* Header */}
        <div style={{ textAlign: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 600 }}>
            {t('app.pausedTitle')}
          </h2>
          <div
            style={{
              fontSize: '0.84rem',
              color: 'var(--text-secondary)',
              marginTop: '0.25rem',
            }}
          >
            {t('app.pausedHint')}
          </div>
        </div>

        {/* Primary Resume Button (absorbs Chromium 1250ms PointerLock cooldown cleanly) */}
        <button
          type="button"
          data-testid="pause-resume-btn"
          onClick={handleResume}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.5rem',
            padding: '0.78rem 1.2rem',
            fontSize: '0.96rem',
            fontWeight: 600,
            color: '#130d07',
            background:
              'linear-gradient(135deg, var(--warm-apt), var(--amber-sodium))',
            border: '1px solid rgba(255, 224, 178, 0.5)',
            borderRadius: 'var(--radius-md)',
          }}
        >
          <Play size={16} />
          <span>{t('app.resume')}</span>
        </button>

        {/* Settings Panel */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.85rem',
            paddingTop: '0.85rem',
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.45rem',
              fontSize: '0.84rem',
              fontWeight: 600,
              color: 'var(--warm-apt)',
            }}
          >
            <SlidersHorizontal size={14} />
            <span>{t('settings.title')}</span>
          </div>

          {/* Language Toggle */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '0.85rem',
            }}
          >
            <span style={{ color: 'var(--text-secondary)' }}>
              {t('settings.language')}
            </span>
            <button
              type="button"
              data-testid="lang-toggle-btn"
              onClick={() => setLanguage(lang === 'ar' ? 'en' : 'ar')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.32rem 0.78rem',
                fontSize: '0.82rem',
                borderRadius: '999px',
                background: 'rgba(232, 155, 72, 0.12)',
                border: '1px solid rgba(232, 155, 72, 0.38)',
                color: 'var(--text-primary)',
              }}
            >
              <Globe size={13} color="var(--amber-sodium)" />
              <span>{t('app.languageToggle')}</span>
            </button>
          </div>

          {/* FOV Slider (65-85) */}
          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.28rem',
              fontSize: '0.83rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--text-secondary)' }}>
                {t('settings.fov')}
              </span>
              <span className="mono" style={{ color: 'var(--warm-apt)' }}>
                {settings.fov}°
              </span>
            </div>
            <input
              type="range"
              min={65}
              max={85}
              step={1}
              value={settings.fov}
              onChange={(e) =>
                updateSettings({ fov: parseInt(e.target.value, 10) })
              }
              style={{ accentColor: 'var(--amber-sodium)' }}
            />
          </label>

          {/* Mouse Sensitivity */}
          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.28rem',
              fontSize: '0.83rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--text-secondary)' }}>
                {t('settings.sensitivity')}
              </span>
              <span className="mono" style={{ color: 'var(--warm-apt)' }}>
                {settings.mouseSensitivity.toFixed(1)}x
              </span>
            </div>
            <input
              type="range"
              min={0.4}
              max={2.2}
              step={0.1}
              value={settings.mouseSensitivity}
              onChange={(e) =>
                updateSettings({
                  mouseSensitivity: parseFloat(e.target.value),
                })
              }
              style={{ accentColor: 'var(--amber-sodium)' }}
            />
          </label>

          {/* Master Volume */}
          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.28rem',
              fontSize: '0.83rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  color: 'var(--text-secondary)',
                }}
              >
                <Volume2 size={13} />
                {t('settings.masterVolume')}
              </span>
              <span className="mono" style={{ color: 'var(--warm-apt)' }}>
                {Math.round(settings.masterVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.masterVolume}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                updateSettings({ masterVolume: v });
                audioDirector.setMasterVolume(v);
              }}
              style={{ accentColor: 'var(--amber-sodium)' }}
            />
          </label>

          {/* Head-Bob Toggle */}
          <label
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '0.84rem',
              cursor: 'pointer',
            }}
          >
            <span style={{ color: 'var(--text-secondary)' }}>
              {t('settings.headBob')}
            </span>
            <input
              type="checkbox"
              checked={settings.headBobEnabled}
              onChange={(e) =>
                updateSettings({ headBobEnabled: e.target.checked })
              }
              style={{
                width: '1.05rem',
                height: '1.05rem',
                accentColor: 'var(--amber-sodium)',
              }}
            />
          </label>
        </div>

        {/* Co-op Section */}
        <div
          style={{
            paddingTop: '0.75rem',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          {sessionMode === 'coop' || showSoloCoop ? (
            <CoopLobbyPanel context="pause" />
          ) : (
            <button
              type="button"
              data-testid="pause-coop-btn"
              onClick={() => {
                audioDirector.playUiClick('paper');
                setShowSoloCoop(true);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem',
                padding: '0.52rem 0.85rem',
                fontSize: '0.84rem',
                borderRadius: 'var(--radius-md)',
                background: 'rgba(232, 155, 72, 0.08)',
                border: '1px solid rgba(232, 155, 72, 0.28)',
                color: 'var(--text-primary)',
              }}
            >
              <Users size={14} color="var(--amber-sodium)" />
              <span>{t('coop.playCoop')}</span>
            </button>
          )}
        </div>

        {/* Quality & Controls Footer */}
        <div
          style={{
            paddingTop: '0.75rem',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.35rem',
            fontSize: '0.75rem',
            color: 'var(--text-muted)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>{t('settings.quality')}</span>
            <span style={{ color: 'var(--text-secondary)' }}>
              {t(qualityLabelKey)}
            </span>
          </div>
          <div style={{ lineHeight: 1.45 }}>{t('hud.controlsBrief')}</div>
        </div>
      </div>
    </div>
  );
}
