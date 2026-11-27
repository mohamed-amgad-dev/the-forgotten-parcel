import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Loader2,
  LogIn,
  LogOut,
  Mic,
  MicOff,
  Play,
  Plus,
  Users,
  Wifi,
} from 'lucide-react';
import { coopManager } from '../net/CoopManager';
import { audioDirector } from '../engine/AudioDirector';
import { useGameStore, useTranslation } from '../store/useGameStore';

interface CoopLobbyPanelProps {
  context: 'title' | 'pause';
  initialRoomCode?: string | null;
  onEnterSquare?: () => void;
}

function copyTextWithFallback(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => execCommandCopy(text));
  }
  return Promise.resolve(execCommandCopy(text));
}

function execCommandCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

export function CoopLobbyPanel({
  context,
  initialRoomCode,
  onEnterSquare,
}: CoopLobbyPanelProps) {
  const sessionMeta = useGameStore((s) => s.sessionMeta);
  const act = useGameStore((s) => s.worldState.act);
  const setLocalPlayerName = useGameStore((s) => s.setLocalPlayerName);
  const { lang, t } = useTranslation();

  const [playerName, setPlayerName] = useState<string>(() => {
    const stored = sessionMeta.localPlayerName?.trim();
    if (stored && stored !== 'Karim') return stored;
    return lang === 'ar' ? 'كريم' : 'Karim';
  });
  const [joinCode, setJoinCode] = useState<string>(
    () => initialRoomCode?.trim().toUpperCase() ?? '',
  );
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);

  // If an invite link code arrives after mount, pre-fill only if field is empty
  useEffect(() => {
    if (initialRoomCode && !joinCode) {
      setJoinCode(initialRoomCode.trim().toUpperCase());
    }
  }, [initialRoomCode, joinCode]);

  const players = Object.values(sessionMeta.players);
  const isCoopActive =
    sessionMeta.mode === 'coop' &&
    Boolean(sessionMeta.roomCode) &&
    sessionMeta.connectionStatus !== 'idle';
  const isBusy =
    sessionMeta.connectionStatus === 'creating' ||
    sessionMeta.connectionStatus === 'joining';

  const handleCreateRoom = useCallback(async () => {
    if (isBusy) return;
    setLocalError(null);
    audioDirector.playUiClick('paper');
    const cleanName = playerName.trim() || (lang === 'ar' ? 'كريم' : 'Karim');
    setLocalPlayerName(cleanName);
    try {
      await coopManager.createRoom(cleanName);
    } catch (err) {
      const msg =
        err instanceof Error && err.message ? err.message : t('coop.status.error');
      setLocalError(msg);
    }
  }, [isBusy, playerName, lang, setLocalPlayerName, t]);

  const handleJoinRoom = useCallback(async () => {
    const code = joinCode.trim().toUpperCase();
    if (isBusy || !code) return;
    setLocalError(null);
    audioDirector.playUiClick('paper');
    const cleanName = playerName.trim() || (lang === 'ar' ? 'كريم' : 'Karim');
    setLocalPlayerName(cleanName);
    try {
      await coopManager.joinRoom(code, cleanName);
    } catch (err) {
      const msg =
        err instanceof Error && err.message ? err.message : t('coop.status.error');
      setLocalError(msg);
    }
  }, [isBusy, joinCode, playerName, lang, setLocalPlayerName, t]);

  const handleLeaveRoom = useCallback(() => {
    audioDirector.playUiClick('paper');
    setLocalError(null);
    coopManager.leaveRoom();
  }, []);

  const handleCopyInvite = useCallback(async () => {
    const url = coopManager.getInviteUrl(sessionMeta.roomCode ?? undefined);
    const ok = await copyTextWithFallback(url);
    if (ok) {
      audioDirector.playUiClick('paper');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }, [sessionMeta.roomCode]);

  const handleVoiceAction = useCallback(async () => {
    if (voiceBusy) return;
    setVoiceBusy(true);
    try {
      if (!sessionMeta.voiceEnabled) {
        await coopManager.toggleVoice();
      } else {
        coopManager.toggleMicMute();
      }
    } finally {
      setVoiceBusy(false);
    }
  }, [voiceBusy, sessionMeta.voiceEnabled]);

  const transportLabelKey =
    sessionMeta.transportMode === 'peerjs'
      ? 'coop.status.peerjs'
      : sessionMeta.transportMode === 'cloud_relay'
        ? 'coop.status.cloudRelay'
        : sessionMeta.transportMode === 'hybrid'
          ? 'coop.status.hybrid'
          : sessionMeta.transportMode === 'local_bridge'
            ? 'coop.status.localBridge'
            : 'coop.status.connected';

  const isLocalOnlyTransport = sessionMeta.transportMode === 'local_bridge';

  const displayError = localError || sessionMeta.errorMessage;
  const hostAlreadyInSquare = act !== 'BOOT' && act !== 'TITLE';

  return (
    <div
      data-testid="coop-lobby-panel"
      className="glass-panel animate-fade-in"
      style={{
        width: context === 'title' ? 'min(92vw, 440px)' : '100%',
        padding: context === 'title' ? '1.1rem 1.25rem' : '0.9rem 1rem',
        borderColor: 'rgba(232, 155, 72, 0.3)',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.8rem',
        textAlign: 'start',
      }}
    >
      {/* Header */}
      <style>{`@keyframes coopSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            fontSize: '0.88rem',
            fontWeight: 600,
            color: 'var(--warm-apt)',
          }}
        >
          <Users size={15} color="var(--amber-sodium)" />
          <span>{t('coop.title')}</span>
        </div>

        {isCoopActive && (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.32rem',
              fontSize: '0.72rem',
              padding: '0.18rem 0.52rem',
              borderRadius: '999px',
              background: isLocalOnlyTransport
                ? 'rgba(232, 155, 72, 0.16)'
                : 'rgba(94, 169, 123, 0.14)',
              border: isLocalOnlyTransport
                ? '1px solid rgba(232, 155, 72, 0.42)'
                : '1px solid rgba(94, 169, 123, 0.35)',
              color: isLocalOnlyTransport ? 'var(--warm-apt)' : '#8ad4a4',
            }}
          >
            <Wifi size={11} />
            <span>{t(transportLabelKey)}</span>
          </span>
        )}
      </div>

      {!isCoopActive ? (
        <>
          <div
            style={{
              fontSize: '0.78rem',
              color: 'var(--text-secondary)',
              lineHeight: 1.4,
            }}
          >
            {t('coop.subtitle')}
          </div>

          {/* Player display name */}
          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.28rem',
              fontSize: '0.78rem',
              color: 'var(--text-secondary)',
            }}
          >
            <span>{t('coop.playerNameLabel')}</span>
            <input
              type="text"
              data-testid="coop-name-input"
              maxLength={24}
              value={playerName}
              placeholder={t('coop.playerNamePlaceholder')}
              onChange={(e) => setPlayerName(e.target.value)}
              style={{
                padding: '0.48rem 0.72rem',
                fontSize: '0.86rem',
                background: 'rgba(7, 16, 25, 0.72)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                color: 'var(--text-primary)',
                userSelect: 'text',
              }}
            />
          </label>

          {/* Create Room action */}
          <button
            type="button"
            data-testid="coop-create-btn"
            disabled={isBusy}
            onClick={() => void handleCreateRoom()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.45rem',
              padding: '0.62rem 1rem',
              fontSize: '0.88rem',
              fontWeight: 600,
              color: '#130d07',
              background:
                'linear-gradient(135deg, var(--warm-apt) 0%, var(--amber-sodium) 100%)',
              border: '1px solid rgba(255, 224, 178, 0.45)',
              borderRadius: 'var(--radius-md)',
              opacity: isBusy ? 0.7 : 1,
            }}
          >
            {sessionMeta.connectionStatus === 'creating' ? (
              <Loader2
                size={15}
                style={{ animation: 'coopSpin 1s linear infinite' }}
              />
            ) : (
              <Plus size={15} />
            )}
            <span>
              {sessionMeta.connectionStatus === 'creating'
                ? t('coop.status.creating')
                : t('coop.createRoom')}
            </span>
          </button>

          {/* Divider + Join by code */}
          <div
            style={{
              display: 'flex',
              alignItems: 'stretch',
              gap: '0.45rem',
              paddingTop: '0.55rem',
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <input
              type="text"
              data-testid="coop-join-code-input"
              maxLength={16}
              value={joinCode}
              placeholder={t('coop.roomCodePlaceholder')}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleJoinRoom();
                }
              }}
              className="mono"
              style={{
                flex: 1,
                minWidth: 0,
                padding: '0.48rem 0.7rem',
                fontSize: '0.85rem',
                letterSpacing: '0.06em',
                background: 'rgba(7, 16, 25, 0.72)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                color: 'var(--text-primary)',
                userSelect: 'text',
              }}
            />
            <button
              type="button"
              data-testid="coop-join-btn"
              disabled={isBusy || !joinCode.trim()}
              onClick={() => void handleJoinRoom()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.38rem',
                padding: '0.48rem 0.85rem',
                fontSize: '0.84rem',
                fontWeight: 600,
                background: 'rgba(232, 155, 72, 0.14)',
                border: '1px solid rgba(232, 155, 72, 0.42)',
                borderRadius: 'var(--radius-sm)',
                color: 'var(--warm-apt)',
                opacity: isBusy || !joinCode.trim() ? 0.5 : 1,
                whiteSpace: 'nowrap',
              }}
            >
              {sessionMeta.connectionStatus === 'joining' ? (
                <Loader2
                  size={14}
                  style={{ animation: 'coopSpin 1s linear infinite' }}
                />
              ) : (
                <LogIn size={14} />
              )}
              <span>
                {sessionMeta.connectionStatus === 'joining'
                  ? t('coop.status.joining')
                  : t('coop.joinRoom')}
              </span>
            </button>
          </div>

          {/* Error banner (preserves input values) */}
          {displayError && (
            <div
              data-testid="coop-error-banner"
              role="alert"
              style={{
                fontSize: '0.78rem',
                color: '#f09591',
                background: 'rgba(217, 83, 79, 0.12)',
                border: '1px solid rgba(217, 83, 79, 0.35)',
                borderRadius: 'var(--radius-sm)',
                padding: '0.45rem 0.65rem',
                lineHeight: 1.4,
              }}
            >
              {displayError.startsWith('coop.') ? t(displayError) : displayError}
            </div>
          )}
        </>
      ) : (
        <>
          {/* Room Code + Copy Invite */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              padding: '0.55rem 0.72rem',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(7, 16, 25, 0.68)',
              border: '1px solid rgba(232, 155, 72, 0.28)',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.12rem' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                {t('coop.roomCodeLabel')}
              </span>
              <span
                data-testid="coop-room-code"
                className="mono"
                style={{
                  fontSize: '1.05rem',
                  fontWeight: 700,
                  letterSpacing: '0.1em',
                  color: 'var(--warm-apt)',
                  userSelect: 'text',
                }}
              >
                {sessionMeta.roomCode}
              </span>
            </div>

            <button
              type="button"
              data-testid="coop-copy-invite-btn"
              onClick={() => void handleCopyInvite()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.42rem 0.72rem',
                fontSize: '0.78rem',
                borderRadius: 'var(--radius-sm)',
                background: copied
                  ? 'rgba(94, 169, 123, 0.18)'
                  : 'rgba(232, 155, 72, 0.14)',
                border: copied
                  ? '1px solid rgba(94, 169, 123, 0.45)'
                  : '1px solid rgba(232, 155, 72, 0.38)',
                color: copied ? '#8ad4a4' : 'var(--text-primary)',
                whiteSpace: 'nowrap',
              }}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              <span>{copied ? t('coop.copied') : t('coop.copyInvite')}</span>
            </button>
          </div>

          {/* Connected Roster */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.38rem' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: '0.76rem',
                color: 'var(--text-secondary)',
              }}
            >
              <span>
                {t('coop.playersCount').replace(
                  '{count}',
                  String(players.length),
                )}
              </span>
              <span className="mono" style={{ color: 'var(--text-muted)' }}>
                {players.length} / {sessionMeta.maxPlayers}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '0.3rem',
              }}
            >
              {players.map((p) => (
                <div
                  key={p.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '0.34rem 0.58rem',
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(16, 28, 42, 0.65)',
                    border: '1px solid rgba(234, 228, 216, 0.08)',
                    fontSize: '0.82rem',
                  }}
                >
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '50%',
                        backgroundColor: p.color,
                        boxShadow: p.isSpeaking
                          ? `0 0 8px ${p.color}`
                          : 'none',
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {p.name}
                    </span>
                  </div>
                  <div style={{ display: 'inline-flex', gap: '0.3rem' }}>
                    {p.isLocal && (
                      <span
                        style={{
                          fontSize: '0.68rem',
                          padding: '0.08rem 0.4rem',
                          borderRadius: '999px',
                          background: 'rgba(234, 228, 216, 0.1)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {t('coop.youBadge')}
                      </span>
                    )}
                    {p.isHost && (
                      <span
                        style={{
                          fontSize: '0.68rem',
                          padding: '0.08rem 0.4rem',
                          borderRadius: '999px',
                          background: 'rgba(232, 155, 72, 0.16)',
                          color: 'var(--warm-apt)',
                        }}
                      >
                        {t('coop.hostBadge')}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Primary Action + Voice / Leave Controls */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {context === 'title' && onEnterSquare && (
              <button
                type="button"
                data-testid="coop-enter-btn"
                onClick={onEnterSquare}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.45rem',
                  padding: '0.68rem 1.1rem',
                  fontSize: '0.92rem',
                  fontWeight: 600,
                  color: '#130d07',
                  background:
                    'linear-gradient(135deg, var(--warm-apt) 0%, var(--amber-sodium) 100%)',
                  border: '1px solid rgba(255, 224, 178, 0.5)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <Play size={15} />
                <span>
                  {hostAlreadyInSquare
                    ? t('app.enterSquare')
                    : t('coop.startWithTeam')}
                </span>
              </button>
            )}

            <div style={{ display: 'flex', gap: '0.45rem' }}>
              {context === 'pause' && (
                <button
                  type="button"
                  data-testid="pause-voice-btn"
                  disabled={voiceBusy}
                  onClick={() => void handleVoiceAction()}
                  style={{
                    flex: 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.35rem',
                    padding: '0.45rem 0.7rem',
                    fontSize: '0.78rem',
                    borderRadius: 'var(--radius-sm)',
                    background:
                      sessionMeta.voiceEnabled && !sessionMeta.micMuted
                        ? 'rgba(94, 169, 123, 0.16)'
                        : 'rgba(234, 228, 216, 0.06)',
                    border:
                      sessionMeta.voiceEnabled && !sessionMeta.micMuted
                        ? '1px solid rgba(94, 169, 123, 0.42)'
                        : '1px solid var(--border-subtle)',
                    color:
                      sessionMeta.voiceEnabled && !sessionMeta.micMuted
                        ? '#8ad4a4'
                        : 'var(--text-secondary)',
                  }}
                >
                  {sessionMeta.voiceEnabled && !sessionMeta.micMuted ? (
                    <Mic size={13} />
                  ) : (
                    <MicOff size={13} />
                  )}
                  <span>
                    {!sessionMeta.voiceEnabled
                      ? t('coop.voice.enable')
                      : sessionMeta.micMuted
                        ? t('coop.voice.unmute')
                        : t('coop.voice.mute')}
                  </span>
                </button>
              )}

              <button
                type="button"
                data-testid="coop-leave-btn"
                onClick={handleLeaveRoom}
                style={{
                  flex: context === 'pause' ? 1 : undefined,
                  width: context === 'title' ? '100%' : undefined,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.35rem',
                  padding: '0.45rem 0.75rem',
                  fontSize: '0.78rem',
                  borderRadius: 'var(--radius-sm)',
                  background: 'rgba(217, 83, 79, 0.1)',
                  border: '1px solid rgba(217, 83, 79, 0.3)',
                  color: '#f09591',
                }}
              >
                <LogOut size={13} />
                <span>{t('coop.leaveRoom')}</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
