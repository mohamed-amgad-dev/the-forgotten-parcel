import { useCallback, useState, type RefObject } from 'react';
import {
  Check,
  ClipboardList,
  Copy,
  Flashlight,
  FlashlightOff,
  Mic,
  MicOff,
  Package,
  Pause,
  Radio,
} from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { audioDirector } from '../engine/AudioDirector';
import { coopManager } from '../net/CoopManager';
import {
  canOpenParcelOnDesk,
  useGameStore,
  useTranslation,
} from '../store/useGameStore';

interface HUDProps {
  engineRef: RefObject<GameEngine | null>;
}

export function HUD({ engineRef }: HUDProps) {
  // Atomic Zustand selectors
  const activeOverlay = useGameStore((s) => s.activeOverlay);
  const hovered = useGameStore((s) => s.hoveredInteractable);
  const flashlightOn = useGameStore((s) => s.flashlightOn);
  const playerZone = useGameStore((s) => s.playerZone);
  const pointerLocked = useGameStore((s) => s.pointerLocked);
  const sessionMode = useGameStore((s) => s.sessionMeta.mode);
  const roomCode = useGameStore((s) => s.sessionMeta.roomCode);
  const maxPlayers = useGameStore((s) => s.sessionMeta.maxPlayers);
  const playersMap = useGameStore((s) => s.sessionMeta.players);
  const voiceEnabled = useGameStore((s) => s.sessionMeta.voiceEnabled);
  const micMuted = useGameStore((s) => s.sessionMeta.micMuted);
  const discoveredCount = useGameStore(
    (s) => s.worldState.discoveredClues.length,
  );
  const radioUnlocked = useGameStore(
    (s) =>
      s.playerZone === 'apartment' ||
      s.playerZone === 'study' ||
      s.worldState.apartmentDoorEntered ||
      s.worldState.discoveredClues.includes('C5'),
  );
  const readyToOpenParcel = useGameStore((s) =>
    canOpenParcelOnDesk(s.worldState),
  );
  const setActiveOverlay = useGameStore((s) => s.setActiveOverlay);
  const { t } = useTranslation();

  const [copiedInvite, setCopiedInvite] = useState(false);

  const openOverlayCleanly = (
    overlay: 'inspect_parcel' | 'deduction' | 'radio' | 'pause',
  ) => {
    engineRef.current?.exitPointerLock();
    audioDirector.playUiClick('paper');
    setActiveOverlay(overlay, overlay === 'inspect_parcel' ? 'parcel' : null);
  };

  const handleToggleFlashlight = () => {
    engineRef.current?.toggleFlashlight();
  };

  const handleCopyInvite = useCallback(() => {
    const url = coopManager.getInviteUrl(roomCode ?? undefined);
    const onCopied = () => {
      audioDirector.playUiClick('paper');
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 1800);
    };
    const fallbackCopy = () => {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        if (document.execCommand('copy')) {
          onCopied();
        }
      } catch {
        // ignore
      }
      document.body.removeChild(ta);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(onCopied).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  }, [roomCode]);

  const handleToggleVoice = useCallback(() => {
    if (!voiceEnabled) {
      void coopManager.toggleVoice();
    } else {
      coopManager.toggleMicMute();
    }
  }, [voiceEnabled]);

  const isGameplayView = activeOverlay === 'none';
  const coopPlayers = sessionMode === 'coop' ? Object.values(playersMap) : [];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-hud)' as unknown as number,
        pointerEvents: 'none',
      }}
    >
      {/* Top Bar: Zone + Clues on Start, Quick Actions on End */}
      <div
        style={{
          position: 'absolute',
          top: '1rem',
          left: '1.15rem',
          right: '1.15rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '0.75rem',
        }}
      >
        {/* Start pills: Zone & Clues Count */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            flexWrap: 'wrap',
          }}
        >
          <div
            className="glass-panel"
            style={{
              padding: '0.38rem 0.78rem',
              fontSize: '0.8rem',
              color: 'var(--text-primary)',
              borderRadius: '999px',
              borderColor: 'rgba(232, 155, 72, 0.28)',
            }}
          >
            {t(`zones.${playerZone}`)}
          </div>

          <div
            data-testid="hud-clues-count"
            className="glass-panel"
            style={{
              padding: '0.38rem 0.78rem',
              fontSize: '0.8rem',
              color: 'var(--text-secondary)',
              borderRadius: '999px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
            }}
          >
            <span>{t('hud.cluesCount')}</span>
            <span
              className="mono"
              style={{ color: 'var(--warm-apt)', fontWeight: 600 }}
            >
              {discoveredCount} / 7
            </span>
          </div>

          {/* Compact Co-op Squad Pill (only visible in co-op mode) */}
          {sessionMode === 'coop' && roomCode && (
            <div
              data-testid="hud-coop-pill"
              className="glass-panel"
              style={{
                padding: '0.28rem 0.62rem',
                fontSize: '0.76rem',
                borderRadius: '999px',
                borderColor: 'rgba(88, 166, 200, 0.35)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                pointerEvents: 'auto',
              }}
            >
              <div
                title={coopPlayers.map((p) => p.name).join(', ')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.24rem',
                }}
              >
                {coopPlayers.map((p) => (
                  <span
                    key={p.id}
                    title={p.name}
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      backgroundColor: p.color,
                      boxShadow: p.isSpeaking
                        ? `0 0 7px ${p.color}`
                        : '0 0 2px rgba(0,0,0,0.6)',
                    }}
                  />
                ))}
              </div>

              <span
                className="mono"
                style={{
                  color: 'var(--warm-apt)',
                  fontWeight: 600,
                  fontSize: '0.74rem',
                }}
              >
                {roomCode}
              </span>

              <span
                className="mono"
                style={{ color: 'var(--text-secondary)', fontSize: '0.72rem' }}
              >
                {coopPlayers.length}/{maxPlayers}
              </span>

              <button
                type="button"
                onClick={handleCopyInvite}
                title={copiedInvite ? t('coop.copied') : t('coop.copyInvite')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0.16rem',
                  background: 'transparent',
                  border: 'none',
                  color: copiedInvite ? '#8ad4a4' : 'var(--text-secondary)',
                }}
              >
                {copiedInvite ? <Check size={12} /> : <Copy size={12} />}
              </button>

              <button
                type="button"
                data-testid="hud-voice-btn"
                onClick={handleToggleVoice}
                title={
                  !voiceEnabled
                    ? t('coop.voice.enable')
                    : micMuted
                      ? t('coop.voice.unmute')
                      : t('coop.voice.mute')
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0.16rem',
                  background: 'transparent',
                  border: 'none',
                  color:
                    voiceEnabled && !micMuted
                      ? '#8ad4a4'
                      : 'var(--text-muted)',
                }}
              >
                {voiceEnabled && !micMuted ? (
                  <Mic size={12} />
                ) : (
                  <MicOff size={12} />
                )}
              </button>
            </div>
          )}
        </div>

        {/* End clickable quick-action pills */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            pointerEvents: 'auto',
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
          }}
        >
          <button
            type="button"
            data-testid="hud-parcel-btn"
            onClick={() => openOverlayCleanly('inspect_parcel')}
            className="glass-panel"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              padding: '0.36rem 0.7rem',
              fontSize: '0.78rem',
              borderRadius: 'var(--radius-md)',
              borderColor: 'rgba(232, 155, 72, 0.3)',
            }}
          >
            <Package size={14} color="var(--amber-sodium)" />
            <span>{t('hud.inspectParcel')}</span>
            <span className="kbd-badge">I</span>
          </button>

          <button
            type="button"
            data-testid="hud-board-btn"
            onClick={() => openOverlayCleanly('deduction')}
            className="glass-panel"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              padding: '0.36rem 0.7rem',
              fontSize: '0.78rem',
              borderRadius: 'var(--radius-md)',
              borderColor: 'rgba(232, 155, 72, 0.3)',
            }}
          >
            <ClipboardList size={14} color="var(--amber-sodium)" />
            <span>{t('hud.deductionBoard')}</span>
            <span className="kbd-badge">Tab</span>
          </button>

          {radioUnlocked && (
            <button
              type="button"
              data-testid="hud-radio-btn"
              onClick={() => openOverlayCleanly('radio')}
              className="glass-panel"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.36rem 0.7rem',
                fontSize: '0.78rem',
                borderRadius: 'var(--radius-md)',
                borderColor: 'rgba(232, 155, 72, 0.3)',
              }}
            >
              <Radio size={14} color="var(--amber-sodium)" />
              <span>{t('hud.radio')}</span>
              <span className="kbd-badge">R</span>
            </button>
          )}

          <button
            type="button"
            data-testid="hud-flashlight-btn"
            onClick={handleToggleFlashlight}
            className="glass-panel"
            title={
              flashlightOn ? t('hud.flashlightOn') : t('hud.flashlightOff')
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              padding: '0.36rem 0.62rem',
              fontSize: '0.78rem',
              borderRadius: 'var(--radius-md)',
              borderColor: flashlightOn
                ? 'rgba(232, 155, 72, 0.45)'
                : 'var(--border-subtle)',
              color: flashlightOn ? 'var(--warm-apt)' : 'var(--text-muted)',
            }}
          >
            {flashlightOn ? (
              <Flashlight size={14} />
            ) : (
              <FlashlightOff size={14} />
            )}
            <span className="kbd-badge">F</span>
          </button>

          <button
            type="button"
            data-testid="hud-pause-btn"
            onClick={() => openOverlayCleanly('pause')}
            className="glass-panel"
            title={t('hud.pause')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              padding: '0.36rem 0.58rem',
              fontSize: '0.78rem',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <Pause size={14} color="var(--text-secondary)" />
          </button>
        </div>
      </div>

      {/* Subtle grounded cue when ready to open parcel on desk in study */}
      {isGameplayView && readyToOpenParcel && playerZone === 'study' && (
        <div
          className="glass-panel animate-fade-in"
          style={{
            position: 'absolute',
            top: '4.2rem',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '0.45rem 1rem',
            fontSize: '0.82rem',
            color: 'var(--warm-apt)',
            borderColor: 'rgba(232, 155, 72, 0.45)',
          }}
        >
          {t('hud.actions.openParcel')}
        </div>
      )}

      {/* Center Reticle */}
      {isGameplayView && (
        <div
          data-testid="hud-reticle"
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            width: hovered ? '9px' : '4px',
            height: hovered ? '9px' : '4px',
            borderRadius: '50%',
            backgroundColor: hovered
              ? 'var(--amber-sodium)'
              : 'rgba(234, 228, 216, 0.78)',
            boxShadow: hovered
              ? '0 0 10px rgba(232, 155, 72, 0.8)'
              : '0 0 4px rgba(0, 0, 0, 0.7)',
            transition: 'width 120ms ease, height 120ms ease, background-color 120ms ease',
          }}
        />
      )}

      {/* Interaction Prompt below center */}
      {isGameplayView && hovered && (
        <div
          data-testid="hud-prompt"
          className="glass-panel animate-fade-in"
          style={{
            position: 'absolute',
            top: 'calc(50% + 26px)',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '0.45rem 0.95rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.55rem',
            borderColor: 'rgba(232, 155, 72, 0.4)',
            pointerEvents: 'auto',
          }}
          onClick={() => engineRef.current?.interactWithHovered()}
        >
          <span className="kbd-badge">{hovered.keyHint || 'E'}</span>
          <span style={{ fontSize: '0.86rem', color: 'var(--warm-apt)', fontWeight: 600 }}>
            {t(hovered.actionKey)}
          </span>
          <span style={{ fontSize: '0.84rem', color: 'var(--text-primary)' }}>
            {t(hovered.labelKey)}
          </span>
        </div>
      )}

      {/* Bottom subtle hint bar */}
      {isGameplayView && (
        <div
          style={{
            position: 'absolute',
            bottom: '0.9rem',
            left: '1.15rem',
            right: '1.15rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '0.74rem',
            color: 'var(--text-muted)',
          }}
        >
          <span>{!pointerLocked ? t('hud.dragLookHint') : ''}</span>
          <span
            style={{
              background: 'rgba(7, 16, 25, 0.65)',
              padding: '0.28rem 0.65rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid rgba(234, 228, 216, 0.09)',
            }}
          >
            {t('hud.controlsBrief')}
          </span>
        </div>
      )}
    </div>
  );
}
