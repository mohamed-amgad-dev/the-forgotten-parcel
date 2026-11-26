import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { Minus, Plus, Radio, Signal, X } from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { audioDirector } from '../engine/AudioDirector';
import { useGameStore, useTranslation } from '../store/useGameStore';
import type { RadioStationFreq } from '../types/game';

interface RadioTunerOverlayProps {
  engineRef: RefObject<GameEngine | null>;
}

const MIN_FREQ = 88.0;
const MAX_FREQ = 108.0;
const LOCK_TOLERANCE = 0.2;

function getStationMatch(freq: number): RadioStationFreq | null {
  if (Math.abs(freq - 94.7) <= LOCK_TOLERANCE) return '94.7';
  if (Math.abs(freq - 103.3) <= LOCK_TOLERANCE) return '103.3';
  return null;
}

function getSignalStrength(freq: number): number {
  const d1 = Math.abs(freq - 94.7);
  const d2 = Math.abs(freq - 103.3);
  const nearest = Math.min(d1, d2);
  return Math.max(0.06, Math.min(1, 1 - nearest / 1.4));
}

export function RadioTunerOverlay({ engineRef }: RadioTunerOverlayProps) {
  const frequency = useGameStore((s) => s.worldState.radioFrequency);
  const tunedStations = useGameStore((s) => s.worldState.radioTunedStations);
  const setRadioFrequency = useGameStore((s) => s.setRadioFrequency);
  const recordRadioStation = useGameStore((s) => s.recordRadioStation);
  const closeOverlay = useGameStore((s) => s.closeOverlay);
  const { t } = useTranslation();

  const lastLockedStationRef = useRef<RadioStationFreq | null>(null);

  const handleClose = useCallback(() => {
    audioDirector.playUiClick('paper');
    closeOverlay();
    engineRef.current?.requestPointerLock();
  }, [closeOverlay, engineRef]);

  // Activate radio close-up audio filter on mount
  useEffect(() => {
    audioDirector.setRadioOverlayActive(true);
    audioDirector.setRadioFrequency(
      useGameStore.getState().worldState.radioFrequency,
    );
    return () => {
      audioDirector.setRadioOverlayActive(false);
    };
  }, []);

  // Sync frequency to audioDirector and detect station locks
  useEffect(() => {
    audioDirector.setRadioFrequency(frequency);
    const matched = getStationMatch(frequency);
    if (matched && lastLockedStationRef.current !== matched) {
      lastLockedStationRef.current = matched;
      recordRadioStation(matched);
      if (matched === '94.7') {
        audioDirector.triggerDtmfSequence('1411');
      }
    } else if (!matched) {
      lastLockedStationRef.current = null;
    }
  }, [frequency, recordRadioStation]);

  const nudgeFrequency = useCallback(
    (delta: number) => {
      const next =
        Math.round(
          Math.max(MIN_FREQ, Math.min(MAX_FREQ, frequency + delta)) * 10,
        ) / 10;
      setRadioFrequency(next);
    },
    [frequency, setRadioFrequency],
  );

  // Keyboard Left/Right fine tuning & Escape close
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        handleClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        nudgeFrequency(e.shiftKey ? 0.5 : 0.1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        nudgeFrequency(e.shiftKey ? -0.5 : -0.1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose, nudgeFrequency]);

  const matchedStation = getStationMatch(frequency);
  const strength = getSignalStrength(frequency);
  const dialPercent = ((frequency - MIN_FREQ) / (MAX_FREQ - MIN_FREQ)) * 100;
  const pencilPercent = ((103.3 - MIN_FREQ) / (MAX_FREQ - MIN_FREQ)) * 100;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-modal)' as unknown as number,
        backgroundColor: 'rgba(5, 11, 18, 0.78)',
        backdropFilter: 'blur(7px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem',
      }}
    >
      <div
        className="glass-panel animate-fade-in"
        style={{
          width: 'min(95vw, 560px)',
          padding: '1.45rem 1.6rem',
          borderColor: 'rgba(206, 113, 60, 0.48)',
          background:
            'linear-gradient(165deg, rgba(24, 18, 14, 0.94) 0%, rgba(11, 18, 28, 0.94) 100%)',
          display: 'flex',
          flexDirection: 'column',
          gap: '1.05rem',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <Radio size={18} color="var(--amber-sodium)" />
            <h2 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 600 }}>
              {t('radio.title')}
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
              padding: '0.32rem',
              display: 'inline-flex',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Illuminated Analog Dial Window */}
        <div
          dir="ltr"
          style={{
            padding: '1.1rem 1.2rem 0.95rem',
            borderRadius: 'var(--radius-md)',
            background:
              'linear-gradient(180deg, rgba(16, 12, 8, 0.96) 0%, rgba(28, 20, 12, 0.92) 100%)',
            border: '1px solid rgba(232, 155, 72, 0.35)',
            boxShadow: 'inset 0 0 24px rgba(232, 155, 72, 0.1)',
          }}
        >
          {/* Frequency & Signal Strength Row */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              marginBottom: '0.9rem',
            }}
          >
            <div
              data-testid="radio-freq-display"
              className="mono"
              style={{
                fontSize: '1.9rem',
                fontWeight: 600,
                color: matchedStation ? 'var(--warm-apt)' : 'var(--amber-sodium)',
                textShadow: matchedStation
                  ? '0 0 14px rgba(242, 184, 109, 0.65)'
                  : '0 0 8px rgba(232, 155, 72, 0.3)',
              }}
            >
              {frequency.toFixed(1)}{' '}
              <span style={{ fontSize: '0.88rem', opacity: 0.8 }}>
                {t('radio.frequencyUnit')}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem',
                fontSize: '0.76rem',
                color: 'var(--text-secondary)',
              }}
            >
              <Signal
                size={14}
                color={
                  matchedStation ? 'var(--success)' : 'var(--amber-sodium)'
                }
              />
              <div
                style={{
                  width: '72px',
                  height: '6px',
                  borderRadius: '999px',
                  background: 'rgba(255,255,255,0.1)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${Math.round(strength * 100)}%`,
                    height: '100%',
                    background: matchedStation
                      ? 'var(--success)'
                      : 'var(--amber-sodium)',
                    transition: 'width 90ms ease',
                  }}
                />
              </div>
            </div>
          </div>

          {/* Analog Scale Bar + Pencil Mark at 103.3 + Needle */}
          <div
            style={{
              position: 'relative',
              height: '36px',
              marginBottom: '0.55rem',
              borderBottom: '1px solid rgba(232, 155, 72, 0.25)',
            }}
          >
            {/* Tick labels */}
            {[88, 92, 96, 100, 104, 108].map((mark) => {
              const pct = ((mark - MIN_FREQ) / (MAX_FREQ - MIN_FREQ)) * 100;
              return (
                <div
                  key={mark}
                  className="mono"
                  style={{
                    position: 'absolute',
                    left: `${pct}%`,
                    bottom: '4px',
                    transform: 'translateX(-50%)',
                    fontSize: '0.68rem',
                    color: 'rgba(234, 228, 216, 0.5)',
                  }}
                >
                  {mark}
                </div>
              );
            })}

            {/* Pencil mark at 103.3 */}
            <div
              title="103.3"
              style={{
                position: 'absolute',
                left: `${pencilPercent}%`,
                top: '0',
                transform: 'translateX(-50%)',
                width: '4px',
                height: '14px',
                borderRadius: '2px',
                background: 'rgba(186, 198, 214, 0.78)',
              }}
            />

            {/* Amber Tuning Needle */}
            <div
              style={{
                position: 'absolute',
                left: `${dialPercent}%`,
                top: '0',
                bottom: '-2px',
                width: '2px',
                background: '#ff6b4a',
                boxShadow: '0 0 8px rgba(255, 107, 74, 0.85)',
                transform: 'translateX(-50%)',
              }}
            />
          </div>

          {/* Slider + Fine-Tune Buttons */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
            }}
          >
            <button
              type="button"
              onClick={() => nudgeFrequency(-0.1)}
              aria-label="-0.1 MHz"
              style={{
                padding: '0.35rem 0.5rem',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(232, 155, 72, 0.12)',
                border: '1px solid rgba(232, 155, 72, 0.35)',
                color: 'var(--warm-apt)',
                display: 'inline-flex',
              }}
            >
              <Minus size={14} />
            </button>

            <input
              type="range"
              data-testid="radio-slider"
              min={MIN_FREQ}
              max={MAX_FREQ}
              step={0.1}
              value={frequency}
              onChange={(e) => setRadioFrequency(parseFloat(e.target.value))}
              style={{
                flex: 1,
                accentColor: 'var(--amber-sodium)',
                cursor: 'pointer',
              }}
            />

            <button
              type="button"
              onClick={() => nudgeFrequency(0.1)}
              aria-label="+0.1 MHz"
              style={{
                padding: '0.35rem 0.5rem',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(232, 155, 72, 0.12)',
                border: '1px solid rgba(232, 155, 72, 0.35)',
                color: 'var(--warm-apt)',
                display: 'inline-flex',
              }}
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {/* Diegetic Broadcast Transcript */}
        <div
          data-testid="radio-transcript"
          style={{
            minHeight: '108px',
            padding: '0.9rem 1.05rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(7, 14, 22, 0.72)',
            border: matchedStation
              ? '1px solid rgba(232, 155, 72, 0.45)'
              : '1px solid var(--border-subtle)',
            whiteSpace: 'pre-line',
            fontSize: '0.9rem',
            lineHeight: 1.7,
            color: matchedStation ? 'var(--text-primary)' : 'var(--text-muted)',
            transition: 'border-color 220ms ease, color 220ms ease',
          }}
        >
          {matchedStation === '94.7' ? (
            <>
              <div>{t('clues.C5.radio947')}</div>
              <div
                className="mono"
                style={{
                  marginTop: '0.55rem',
                  fontSize: '0.86rem',
                  color: 'var(--warm-apt)',
                  letterSpacing: '0.18em',
                }}
              >
                DTMF: 1 — 4 — 1 — 1
              </div>
            </>
          ) : matchedStation === '103.3' ? (
            t('clues.C5.radio1033')
          ) : (
            t('radio.staticNoise')
          )}
        </div>

        {/* Hint & Tuned Stations */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            flexWrap: 'wrap',
            fontSize: '0.77rem',
            color: 'var(--text-secondary)',
          }}
        >
          <span style={{ flex: 1, lineHeight: 1.45 }}>{t('radio.hint')}</span>
          {tunedStations.length > 0 && (
            <div style={{ display: 'flex', gap: '0.35rem' }}>
              {tunedStations.map((st) => (
                <span
                  key={st}
                  className="mono"
                  style={{
                    padding: '0.18rem 0.5rem',
                    borderRadius: '999px',
                    background: 'rgba(94, 169, 123, 0.16)',
                    border: '1px solid rgba(94, 169, 123, 0.4)',
                    color: 'var(--success)',
                    fontSize: '0.72rem',
                  }}
                >
                  {st}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
