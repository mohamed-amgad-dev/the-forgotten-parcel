import { useCallback, useEffect, useState, type RefObject } from 'react';
import { Delete, Lock, Unlock, X } from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { audioDirector } from '../engine/AudioDirector';
import { useGameStore, useTranslation } from '../store/useGameStore';

interface KeypadOverlayProps {
  engineRef: RefObject<GameEngine | null>;
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

export function KeypadOverlay({ engineRef }: KeypadOverlayProps) {
  const submitKeypadCode = useGameStore((s) => s.submitKeypadCode);
  const closeOverlay = useGameStore((s) => s.closeOverlay);
  const studyDoorUnlocked = useGameStore((s) => s.worldState.studyDoorUnlocked);
  const { t } = useTranslation();

  const [code, setCode] = useState('');
  const [status, setStatus] = useState<'idle' | 'error' | 'unlocked'>(
    studyDoorUnlocked ? 'unlocked' : 'idle',
  );

  const handleClose = useCallback(() => {
    closeOverlay();
    engineRef.current?.requestPointerLock();
  }, [closeOverlay, engineRef]);

  const handleDigit = useCallback(
    (d: string) => {
      if (status === 'unlocked') return;
      audioDirector.playUiClick('lock_tick');
      setStatus('idle');
      setCode((prev) => (prev.length < 4 ? prev + d : prev));
    },
    [status],
  );

  const handleClear = useCallback(() => {
    if (status === 'unlocked') return;
    audioDirector.playUiClick('lock_tick');
    setCode('');
    setStatus('idle');
  }, [status]);

  const handleBackspace = useCallback(() => {
    if (status === 'unlocked') return;
    audioDirector.playUiClick('lock_tick');
    setCode((prev) => prev.slice(0, -1));
    setStatus('idle');
  }, [status]);

  const handleSubmit = useCallback(() => {
    if (status === 'unlocked' || code.length === 0) return;
    const ok = submitKeypadCode(code);
    if (ok) {
      audioDirector.playUiClick('unlock');
      setStatus('unlocked');
      window.setTimeout(() => {
        closeOverlay();
        engineRef.current?.requestPointerLock();
      }, 650);
    } else {
      audioDirector.playUiClick('error');
      setStatus('error');
      setCode('');
    }
  }, [code, status, submitKeypadCode, closeOverlay, engineRef]);

  // Keyboard number & Enter/Backspace/Escape support
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleSubmit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDigit, handleBackspace, handleSubmit, handleClose]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-modal)' as unknown as number,
        backgroundColor: 'rgba(5, 11, 18, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem',
      }}
    >
      <div
        className="glass-panel animate-fade-in"
        style={{
          width: 'min(94vw, 350px)',
          padding: '1.5rem',
          borderColor:
            status === 'unlocked'
              ? 'rgba(94, 169, 123, 0.6)'
              : status === 'error'
                ? 'rgba(217, 83, 79, 0.55)'
                : 'rgba(232, 155, 72, 0.35)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {status === 'unlocked' ? (
              <Unlock size={18} color="var(--success)" />
            ) : (
              <Lock size={18} color="var(--amber-sodium)" />
            )}
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600 }}>
              {t('keypad.title')}
            </h2>
          </div>

          <button
            type="button"
            data-testid="overlay-close-btn"
            onClick={handleClose}
            aria-label={t('app.close')}
            style={{
              background: 'transparent',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.3rem',
              display: 'inline-flex',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            fontSize: '0.82rem',
            color: 'var(--text-secondary)',
            marginBottom: '0.9rem',
          }}
        >
          {t('keypad.prompt')}
        </div>

        {/* 4-digit mechanical slot display */}
        <div
          dir="ltr"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: '0.55rem',
            marginBottom: '1.1rem',
          }}
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="mono"
              style={{
                height: '3.2rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '1.45rem',
                fontWeight: 600,
                background: 'rgba(6, 12, 20, 0.85)',
                border:
                  status === 'unlocked'
                    ? '1px solid var(--success)'
                    : idx === code.length
                      ? '1px solid var(--amber-sodium)'
                      : '1px solid rgba(234, 228, 216, 0.16)',
                borderRadius: 'var(--radius-md)',
                color:
                  status === 'unlocked' ? 'var(--success)' : 'var(--warm-apt)',
              }}
            >
              {code[idx] ?? '·'}
            </div>
          ))}
        </div>

        {/* Feedback line */}
        <div
          style={{
            minHeight: '1.35rem',
            fontSize: '0.8rem',
            marginBottom: '0.8rem',
            textAlign: 'center',
            color:
              status === 'unlocked'
                ? 'var(--success)'
                : status === 'error'
                  ? '#f09591'
                  : 'var(--text-muted)',
          }}
        >
          {status === 'unlocked'
            ? t('keypad.unlocked')
            : status === 'error'
              ? t('keypad.wrongCode')
              : ''}
        </div>

        {/* Mechanical Number Grid */}
        <div
          dir="ltr"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '0.5rem',
          }}
        >
          {DIGITS.slice(0, 9).map((d) => (
            <button
              key={d}
              type="button"
              data-testid={`keypad-key-${d}`}
              onClick={() => handleDigit(d)}
              className="mono"
              style={{
                height: '2.9rem',
                fontSize: '1.1rem',
                fontWeight: 600,
                background: 'rgba(18, 30, 44, 0.9)',
                border: '1px solid rgba(234, 228, 216, 0.16)',
                borderRadius: 'var(--radius-md)',
                color: 'var(--text-primary)',
              }}
            >
              {d}
            </button>
          ))}

          <button
            type="button"
            onClick={handleClear}
            style={{
              height: '2.9rem',
              fontSize: '0.82rem',
              background: 'rgba(18, 30, 44, 0.65)',
              border: '1px solid rgba(234, 228, 216, 0.14)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text-secondary)',
            }}
          >
            {t('keypad.clear')}
          </button>

          <button
            type="button"
            data-testid="keypad-key-0"
            onClick={() => handleDigit('0')}
            className="mono"
            style={{
              height: '2.9rem',
              fontSize: '1.1rem',
              fontWeight: 600,
              background: 'rgba(18, 30, 44, 0.9)',
              border: '1px solid rgba(234, 228, 216, 0.16)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text-primary)',
            }}
          >
            0
          </button>

          <button
            type="button"
            onClick={handleBackspace}
            aria-label="Backspace"
            style={{
              height: '2.9rem',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(18, 30, 44, 0.65)',
              border: '1px solid rgba(234, 228, 216, 0.14)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text-secondary)',
            }}
          >
            <Delete size={16} />
          </button>
        </div>

        {/* Submit Button */}
        <button
          type="button"
          data-testid="keypad-submit"
          onClick={handleSubmit}
          disabled={code.length !== 4 || status === 'unlocked'}
          style={{
            marginTop: '0.85rem',
            width: '100%',
            padding: '0.72rem',
            fontSize: '0.94rem',
            fontWeight: 600,
            borderRadius: 'var(--radius-md)',
            border: '1px solid rgba(232, 155, 72, 0.45)',
            background:
              code.length === 4 && status !== 'unlocked'
                ? 'linear-gradient(135deg, var(--warm-apt), var(--amber-sodium))'
                : 'rgba(232, 155, 72, 0.14)',
            color:
              code.length === 4 && status !== 'unlocked'
                ? '#130d07'
                : 'var(--text-muted)',
            cursor:
              code.length === 4 && status !== 'unlocked'
                ? 'pointer'
                : 'not-allowed',
          }}
        >
          {t('keypad.submit')}
        </button>
      </div>
    </div>
  );
}
