import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { coopManager } from '../net/CoopManager';
import { audioDirector } from '../engine/AudioDirector';
import { useGameStore, useTranslation } from '../store/useGameStore';
import type { CoopSignalType } from '../types/game';

interface CoopChatPanelProps {
  engineRef: RefObject<GameEngine | null>;
}

const SIGNALS: { key: string; type: CoopSignalType }[] = [
  { key: '1', type: 'come_here' },
  { key: '2', type: 'found_something' },
  { key: '3', type: 'check_board' },
  { key: '4', type: 'listen_radio' },
];

const FADE_DURATION_MS = 10_000;
const SIGNAL_COOLDOWN_MS = 1_200;

export function CoopChatPanel({ engineRef }: CoopChatPanelProps) {
  const mode = useGameStore((s) => s.sessionMeta.mode);
  const act = useGameStore((s) => s.worldState.act);
  const activeOverlay = useGameStore((s) => s.activeOverlay);
  const twistSilenceStartedAt = useGameStore(
    (s) => s.worldState.twistSilenceStartedAt,
  );
  const twistSilenceComplete = useGameStore(
    (s) => s.worldState.twistSilenceComplete,
  );
  const chatMessages = useGameStore((s) => s.chatMessages);
  const chatInputOpen = useGameStore((s) => s.chatInputOpen);
  const setChatInputOpen = useGameStore((s) => s.setChatInputOpen);
  const { t } = useTranslation();

  const [draft, setDraft] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastSignalAtRef = useRef<number>(0);

  const isTwistSilence = Boolean(twistSilenceStartedAt && !twistSilenceComplete);
  const shouldRender =
    mode === 'coop' &&
    act !== 'BOOT' &&
    act !== 'TITLE' &&
    act !== 'EPILOGUE' &&
    !isTwistSilence &&
    activeOverlay === 'none';

  // Gentle fade-out timer only while recent messages exist and chat input is closed
  useEffect(() => {
    if (!shouldRender || chatInputOpen || chatMessages.length === 0) return;
    const latest = chatMessages[chatMessages.length - 1];
    if (Date.now() - latest.timestamp > FADE_DURATION_MS + 1500) return;

    const interval = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [shouldRender, chatInputOpen, chatMessages]);

  // Focus input smoothly when opened
  useEffect(() => {
    if (shouldRender && chatInputOpen) {
      setNow(Date.now());
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [shouldRender, chatInputOpen]);

  // Close chat input cleanly if hidden due to overlay or TWIST silence
  useEffect(() => {
    if (!shouldRender && chatInputOpen) {
      setChatInputOpen(false);
    }
  }, [shouldRender, chatInputOpen, setChatInputOpen]);

  const triggerSignal = useCallback(
    (signalType: CoopSignalType) => {
      const currentTime = Date.now();
      if (currentTime - lastSignalAtRef.current < SIGNAL_COOLDOWN_MS) return;
      lastSignalAtRef.current = currentTime;
      const pos = engineRef.current?.getLocalPlayerPosition() ?? [0, 1.65, 9];
      audioDirector.playUiClick('paper');
      coopManager.sendSignal(signalType, pos);
      setNow(currentTime);
    },
    [engineRef],
  );

  const openChat = useCallback(() => {
    engineRef.current?.exitPointerLock();
    setChatInputOpen(true);
  }, [engineRef, setChatInputOpen]);

  const handleSend = useCallback(() => {
    const clean = draft.trim();
    if (clean) {
      coopManager.sendChat(clean);
      setNow(Date.now());
    }
    setDraft('');
    setChatInputOpen(false);
  }, [draft, setChatInputOpen]);

  // Global hotkeys (T for chat, 1-4 for quiet signals) when in gameplay view
  useEffect(() => {
    if (!shouldRender) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;

      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (chatInputOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setDraft('');
          setChatInputOpen(false);
        }
        return;
      }

      if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        e.stopPropagation();
        openChat();
        return;
      }

      const matchedSignal = SIGNALS.find((s) => s.key === e.key);
      if (matchedSignal) {
        e.preventDefault();
        triggerSignal(matchedSignal.type);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [shouldRender, chatInputOpen, openChat, setChatInputOpen, triggerSignal]);

  if (!shouldRender) return null;

  const recentMessages = chatMessages.slice(-4).filter((msg) => {
    if (chatInputOpen) return true;
    return now - msg.timestamp < FADE_DURATION_MS;
  });

  return (
    <div
      data-testid="coop-chat-panel"
      style={{
        position: 'fixed',
        bottom: '3.15rem',
        insetInlineStart: '1.15rem',
        zIndex: 18,
        width: 'min(360px, 44vw)',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.45rem',
        pointerEvents: 'none',
      }}
    >
      {/* Fading Whisper Messages (max 4) */}
      {recentMessages.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.28rem',
          }}
        >
          {recentMessages.map((msg) => {
            const age = Math.max(0, now - msg.timestamp);
            const opacity = chatInputOpen
              ? 0.96
              : age > FADE_DURATION_MS - 2000
                ? Math.max(0, (FADE_DURATION_MS - age) / 2000)
                : 0.92;

            const bodyText = msg.signalType
              ? t(`coop.signals.${msg.signalType}`)
              : (msg.text ?? '');

            return (
              <div
                key={msg.id}
                style={{
                  background: 'rgba(7, 16, 25, 0.72)',
                  backdropFilter: 'blur(8px)',
                  WebkitBackdropFilter: 'blur(8px)',
                  border: '1px solid rgba(234, 228, 216, 0.1)',
                  borderRadius: 'var(--radius-md)',
                  padding: '0.32rem 0.62rem',
                  fontSize: '0.78rem',
                  lineHeight: 1.4,
                  opacity,
                  transition: 'opacity 400ms ease',
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: '0.4rem',
                  maxWidth: '100%',
                  wordBreak: 'break-word',
                }}
              >
                {!msg.isSystem && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                      fontWeight: 600,
                      color: msg.senderColor || 'var(--warm-apt)',
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        backgroundColor: msg.senderColor || 'var(--warm-apt)',
                      }}
                    />
                    <span>{msg.senderName}</span>
                  </span>
                )}
                <span
                  style={{
                    color: msg.isSystem
                      ? 'var(--text-muted)'
                      : msg.signalType
                        ? 'var(--warm-apt)'
                        : 'var(--text-primary)',
                    fontStyle: msg.isSystem ? 'italic' : 'normal',
                  }}
                >
                  {bodyText}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Sleek Dark Chat Input (when open) */}
      {chatInputOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.35rem',
            pointerEvents: 'auto',
          }}
        >
          <input
            ref={inputRef}
            type="text"
            data-testid="coop-chat-input"
            maxLength={140}
            value={draft}
            placeholder={t('coop.chat.placeholder')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setDraft('');
                setChatInputOpen(false);
                return;
              }
              e.stopPropagation();
            }}
            style={{
              flex: 1,
              minWidth: 0,
              padding: '0.42rem 0.68rem',
              fontSize: '0.8rem',
              background: 'rgba(7, 16, 25, 0.9)',
              border: '1px solid rgba(232, 155, 72, 0.45)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text-primary)',
              userSelect: 'text',
            }}
          />
          <button
            type="submit"
            title={t('coop.chat.send')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '0.42rem 0.62rem',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(232, 155, 72, 0.2)',
              border: '1px solid rgba(232, 155, 72, 0.45)',
              color: 'var(--warm-apt)',
            }}
          >
            <Send size={13} />
          </button>
        </form>
      )}

      {/* Compact Row of 4 Quiet Signals (1-4) + Chat Toggle (T) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.32rem',
          flexWrap: 'wrap',
          pointerEvents: 'auto',
        }}
      >
        {SIGNALS.map((sig) => (
          <button
            key={sig.type}
            type="button"
            data-testid={`coop-signal-${sig.type}`}
            onClick={() => triggerSignal(sig.type)}
            title={t(`coop.signals.${sig.type}`)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.28rem',
              padding: '0.22rem 0.5rem',
              fontSize: '0.72rem',
              borderRadius: '999px',
              background: 'rgba(9, 17, 27, 0.78)',
              border: '1px solid rgba(234, 228, 216, 0.14)',
              color: 'var(--text-secondary)',
              backdropFilter: 'blur(8px)',
              WebkitBackdropFilter: 'blur(8px)',
            }}
          >
            <span
              className="mono"
              style={{
                fontSize: '0.68rem',
                color: 'var(--amber-sodium)',
                fontWeight: 600,
              }}
            >
              {sig.key}
            </span>
            <span>{t(`coop.signals.${sig.type}`)}</span>
          </button>
        ))}

        <button
          type="button"
          data-testid="coop-chat-toggle"
          onClick={() => {
            if (chatInputOpen) {
              setChatInputOpen(false);
            } else {
              openChat();
            }
          }}
          title={t('coop.chat.hint')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.28rem',
            padding: '0.22rem 0.52rem',
            fontSize: '0.72rem',
            borderRadius: '999px',
            background: chatInputOpen
              ? 'rgba(232, 155, 72, 0.22)'
              : 'rgba(9, 17, 27, 0.78)',
            border: chatInputOpen
              ? '1px solid rgba(232, 155, 72, 0.5)'
              : '1px solid rgba(234, 228, 216, 0.14)',
            color: chatInputOpen ? 'var(--warm-apt)' : 'var(--text-secondary)',
            backdropFilter: 'blur(8px)',
            WebkitBackdropFilter: 'blur(8px)',
          }}
        >
          <MessageSquare size={12} />
          <span className="mono" style={{ fontSize: '0.68rem', fontWeight: 600 }}>
            T
          </span>
        </button>
      </div>
    </div>
  );
}
