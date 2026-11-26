import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  FileText,
  PackageOpen,
  RotateCcw,
  Sparkles,
  Watch,
  X,
} from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { ParcelInspector3D } from '../engine/world/ParcelInspector3D';
import { audioDirector } from '../engine/AudioDirector';
import {
  canOpenParcelOnDesk,
  CLUES_DATA,
  getClueById,
  getExtraById,
  useGameStore,
  useTranslation,
} from '../store/useGameStore';
import type { ClueId, ExtraInspectableId } from '../types/game';

interface InspectionOverlayProps {
  engineRef: RefObject<GameEngine | null>;
}

const CLUE_IDS = new Set<string>(CLUES_DATA.clues.map((c) => c.id));
const EXTRA_IDS = new Set<string>(CLUES_DATA.extras.map((e) => e.id));

export function InspectionOverlay({ engineRef }: InspectionOverlayProps) {
  const activeOverlay = useGameStore((s) => s.activeOverlay);
  const activeDocumentId = useGameStore((s) => s.activeDocumentId);
  const discoveredClues = useGameStore((s) => s.worldState.discoveredClues);
  const reframedClues = useGameStore((s) => s.worldState.reframedClues);
  const parcelTapePeeled = useGameStore((s) => s.worldState.parcelTapePeeled);
  const parcelOpened = useGameStore((s) => s.worldState.parcelOpened);
  const twistSilenceStartedAt = useGameStore(
    (s) => s.worldState.twistSilenceStartedAt,
  );
  const twistSilenceComplete = useGameStore(
    (s) => s.worldState.twistSilenceComplete,
  );
  const readyToOpenParcel = useGameStore((s) =>
    canOpenParcelOnDesk(s.worldState),
  );

  const peelParcelTape = useGameStore((s) => s.peelParcelTape);
  const openParcelOnDesk = useGameStore((s) => s.openParcelOnDesk);
  const enterEpilogue = useGameStore((s) => s.enterEpilogue);
  const closeOverlay = useGameStore((s) => s.closeOverlay);
  const setActiveOverlay = useGameStore((s) => s.setActiveOverlay);
  const { t } = useTranslation();

  const [parcelTab, setParcelTab] = useState<'label' | 'slip'>('label');
  const parcelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inspectorRef = useRef<ParcelInspector3D | null>(null);

  const inTwistSilence = Boolean(
    parcelOpened && twistSilenceStartedAt && !twistSilenceComplete,
  );

  const handleClose = useCallback(() => {
    if (inTwistSilence) return;
    audioDirector.playUiClick('paper');
    closeOverlay();
    engineRef.current?.requestPointerLock();
  }, [inTwistSilence, closeOverlay, engineRef]);

  const handlePeelTape = useCallback(() => {
    if (parcelTapePeeled) return;
    audioDirector.playUiClick('tape_peel');
    peelParcelTape();
  }, [parcelTapePeeled, peelParcelTape]);

  const handleOpenParcel = useCallback(() => {
    if (!readyToOpenParcel) return;
    audioDirector.triggerTwistSilence(2.5);
    openParcelOnDesk();
  }, [readyToOpenParcel, openParcelOnDesk]);

  const handleContinueToWindow = useCallback(() => {
    audioDirector.playUiClick('paper');
    engineRef.current?.focusWindowForEpilogue();
    enterEpilogue();
  }, [engineRef, enterEpilogue]);

  // Escape key closes overlay
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  // Mount ParcelInspector3D when inspecting parcel
  useEffect(() => {
    if (activeOverlay !== 'inspect_parcel') return;
    const canvas = parcelCanvasRef.current;
    if (!canvas) return;

    const inspector = new ParcelInspector3D(canvas, {
      tapePeeled: useGameStore.getState().worldState.parcelTapePeeled,
      parcelOpened: useGameStore.getState().worldState.parcelOpened,
      onPeelTape: () => {
        if (!useGameStore.getState().worldState.parcelTapePeeled) {
          audioDirector.playUiClick('tape_peel');
          useGameStore.getState().peelParcelTape();
        }
      },
    });
    inspectorRef.current = inspector;

    return () => {
      inspector.dispose();
      inspectorRef.current = null;
    };
  }, [activeOverlay]);

  // Sync parcel state changes to 3D mini-inspector
  useEffect(() => {
    inspectorRef.current?.setTapePeeled(parcelTapePeeled);
  }, [parcelTapePeeled]);

  useEffect(() => {
    inspectorRef.current?.setParcelOpened(parcelOpened);
  }, [parcelOpened]);

  if (activeOverlay === 'inspect_parcel') {
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 'var(--z-modal)' as unknown as number,
          backgroundColor: inTwistSilence
            ? 'rgba(4, 9, 15, 0.92)'
            : 'rgba(5, 11, 18, 0.78)',
          backdropFilter: 'blur(8px)',
          transition: 'background-color 700ms ease',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1.25rem',
        }}
      >
        <div
          className="glass-panel animate-fade-in"
          style={{
            width: 'min(96vw, 960px)',
            maxHeight: '90vh',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            overflow: 'hidden',
            borderColor: 'rgba(232, 155, 72, 0.35)',
          }}
        >
          {/* 3D Interactive Parcel Viewport */}
          <div
            style={{
              position: 'relative',
              minHeight: '340px',
              background:
                'radial-gradient(circle at 50% 45%, #162333 0%, #071019 100%)',
              borderInlineEnd: '1px solid var(--border-subtle)',
            }}
          >
            <canvas
              ref={parcelCanvasRef}
              style={{
                width: '100%',
                height: '100%',
                minHeight: '340px',
                cursor: 'grab',
              }}
            />

            <div
              style={{
                position: 'absolute',
                bottom: '0.8rem',
                left: '0.85rem',
                right: '0.85rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                pointerEvents: 'none',
              }}
            >
              <span
                style={{
                  fontSize: '0.76rem',
                  color: 'var(--text-secondary)',
                  background: 'rgba(7, 16, 25, 0.72)',
                  padding: '0.28rem 0.6rem',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                {t('inspection.dragToRotate')}
              </span>
              <button
                type="button"
                onClick={() => inspectorRef.current?.resetView()}
                title="Reset View"
                style={{
                  pointerEvents: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  padding: '0.3rem 0.55rem',
                  fontSize: '0.75rem',
                  background: 'rgba(7, 16, 25, 0.75)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-secondary)',
                }}
              >
                <RotateCcw size={13} />
              </button>
            </div>
          </div>

          {/* Diegetic Details Panel */}
          <div
            style={{
              padding: '1.35rem 1.5rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.95rem',
              overflowY: 'auto',
              maxHeight: '90vh',
            }}
          >
            {/* Header */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 600 }}>
                  {t('inspection.parcelTitle')}
                </h2>
                <div
                  className="mono"
                  style={{
                    fontSize: '0.76rem',
                    color: 'var(--amber-sodium)',
                    marginTop: '0.15rem',
                  }}
                >
                  EG-419-08 · 14/11/2019
                </div>
              </div>

              {!inTwistSilence && (
                <button
                  type="button"
                  data-testid="overlay-close-btn"
                  onClick={handleClose}
                  aria-label={t('app.close')}
                  style={{
                    background: 'transparent',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.35rem',
                    display: 'inline-flex',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <X size={16} />
                </button>
              )}
            </div>

            {/* 2.5s TWIST Silence Hushed Transition */}
            {inTwistSilence ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minHeight: '220px',
                  gap: '0.75rem',
                  color: 'var(--text-secondary)',
                }}
              >
                <span
                  className="mono"
                  style={{ fontSize: '1.4rem', letterSpacing: '0.35em' }}
                >
                  {t('epilogue.silencePrompt')}
                </span>
              </div>
            ) : parcelOpened ? (
              /* Opened Parcel Contents: Watch + Fawzy Receipt + 2-Line Note */
              <div
                className="animate-fade-in"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.9rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.55rem',
                    padding: '0.55rem 0.8rem',
                    background: 'rgba(232, 155, 72, 0.1)',
                    border: '1px solid rgba(232, 155, 72, 0.35)',
                    borderRadius: 'var(--radius-md)',
                    fontSize: '0.86rem',
                    color: 'var(--warm-apt)',
                  }}
                >
                  <Watch size={16} />
                  <span>{t('inspection.watchLabel')}</span>
                </div>

                {/* Watchmaker Receipt */}
                <div
                  className="paper-sheet"
                  style={{ padding: '0.85rem 1rem' }}
                >
                  <div
                    style={{
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      color: 'var(--ink-paper-muted)',
                      marginBottom: '0.35rem',
                      textTransform: 'uppercase',
                    }}
                  >
                    {t('inspection.watchReceiptLabel')}
                  </div>
                  <div
                    style={{
                      whiteSpace: 'pre-line',
                      fontSize: '0.84rem',
                      lineHeight: 1.6,
                    }}
                  >
                    {t('clues.C7.watchReceipt')}
                  </div>
                </div>

                {/* Two-Line Handwritten Note */}
                <div
                  className="paper-sheet"
                  style={{
                    padding: '1.05rem 1.15rem',
                    borderInlineStart: '3px solid var(--amber-deep)',
                  }}
                >
                  <div
                    style={{
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      color: 'var(--ink-paper-muted)',
                      marginBottom: '0.45rem',
                    }}
                  >
                    {t('inspection.letterLabel')}
                  </div>
                  <div
                    style={{
                      whiteSpace: 'pre-line',
                      fontSize: '0.98rem',
                      fontWeight: 500,
                      lineHeight: 1.75,
                      color: 'var(--ink-paper)',
                    }}
                  >
                    {t('clues.C7.finalLetter')}
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="parcel-continue-window-btn"
                  onClick={handleContinueToWindow}
                  style={{
                    marginTop: '0.25rem',
                    padding: '0.78rem 1.2rem',
                    fontSize: '0.94rem',
                    fontWeight: 600,
                    color: '#130d07',
                    background:
                      'linear-gradient(135deg, var(--warm-apt), var(--amber-sodium))',
                    border: '1px solid rgba(255, 224, 178, 0.5)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  {t('inspection.continueToWindow')}
                </button>
              </div>
            ) : (
              /* Closed Parcel: Label + Shift Slip + Peel Tape + Optional Open */
              <>
                <div style={{ display: 'flex', gap: '0.45rem' }}>
                  <button
                    type="button"
                    onClick={() => setParcelTab('label')}
                    style={{
                      flex: 1,
                      padding: '0.48rem 0.75rem',
                      fontSize: '0.84rem',
                      fontWeight: parcelTab === 'label' ? 600 : 400,
                      borderRadius: 'var(--radius-md)',
                      border:
                        parcelTab === 'label'
                          ? '1px solid var(--border-amber)'
                          : '1px solid var(--border-subtle)',
                      background:
                        parcelTab === 'label'
                          ? 'rgba(232, 155, 72, 0.14)'
                          : 'transparent',
                      color:
                        parcelTab === 'label'
                          ? 'var(--warm-apt)'
                          : 'var(--text-secondary)',
                    }}
                  >
                    {t('inspection.labelTab')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setParcelTab('slip')}
                    style={{
                      flex: 1,
                      padding: '0.48rem 0.75rem',
                      fontSize: '0.84rem',
                      fontWeight: parcelTab === 'slip' ? 600 : 400,
                      borderRadius: 'var(--radius-md)',
                      border:
                        parcelTab === 'slip'
                          ? '1px solid var(--border-amber)'
                          : '1px solid var(--border-subtle)',
                      background:
                        parcelTab === 'slip'
                          ? 'rgba(232, 155, 72, 0.14)'
                          : 'transparent',
                      color:
                        parcelTab === 'slip'
                          ? 'var(--warm-apt)'
                          : 'var(--text-secondary)',
                    }}
                  >
                    {t('inspection.shiftSlipTab')}
                  </button>
                </div>

                {parcelTab === 'label' ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.85rem',
                    }}
                  >
                    <div
                      className="paper-sheet"
                      style={{
                        padding: '1rem 1.1rem',
                        whiteSpace: 'pre-line',
                        fontSize: '0.9rem',
                        lineHeight: 1.7,
                      }}
                    >
                      {t('clues.C1.labelSurface')}
                    </div>

                    {!parcelTapePeeled ? (
                      <button
                        type="button"
                        data-testid="parcel-peel-btn"
                        onClick={handlePeelTape}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '0.5rem',
                          padding: '0.72rem 1rem',
                          fontSize: '0.9rem',
                          fontWeight: 600,
                          borderRadius: 'var(--radius-md)',
                          background: 'rgba(232, 155, 72, 0.16)',
                          border: '1px solid var(--amber-sodium)',
                          color: 'var(--warm-apt)',
                        }}
                      >
                        <Sparkles size={15} />
                        <span>{t('inspection.peelTapeBtn')}</span>
                      </button>
                    ) : (
                      <div
                        className="paper-sheet animate-fade-in"
                        style={{
                          padding: '0.95rem 1.1rem',
                          borderColor: 'rgba(159, 45, 40, 0.45)',
                        }}
                      >
                        <div
                          style={{
                            fontSize: '0.76rem',
                            fontWeight: 700,
                            color: 'var(--ink-stamp-red)',
                            marginBottom: '0.4rem',
                          }}
                        >
                          {t('inspection.tapePeeledBadge')}
                        </div>
                        <div
                          style={{
                            whiteSpace: 'pre-line',
                            fontSize: '0.88rem',
                            lineHeight: 1.65,
                            color: 'var(--ink-paper)',
                          }}
                        >
                          {t('clues.C1.labelReframe')}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    className="paper-sheet animate-fade-in"
                    style={{
                      padding: '1.05rem 1.15rem',
                      whiteSpace: 'pre-line',
                      fontSize: '0.92rem',
                      lineHeight: 1.75,
                    }}
                  >
                    {t('clues.C1.shiftSlip')}
                  </div>
                )}

                {readyToOpenParcel && (
                  <button
                    type="button"
                    data-testid="parcel-open-btn"
                    onClick={handleOpenParcel}
                    style={{
                      marginTop: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.55rem',
                      padding: '0.82rem 1.1rem',
                      fontSize: '0.95rem',
                      fontWeight: 600,
                      color: '#130d07',
                      background:
                        'linear-gradient(135deg, var(--warm-apt), var(--amber-sodium))',
                      border: '1px solid rgba(255, 224, 178, 0.5)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <PackageOpen size={17} />
                    <span>{t('inspection.openParcelBtn')}</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Document Inspection Mode (inspect_doc)
  const isClue = activeDocumentId ? CLUE_IDS.has(activeDocumentId) : false;
  const isExtra = activeDocumentId ? EXTRA_IDS.has(activeDocumentId) : false;
  const clueDef = isClue ? getClueById(activeDocumentId as ClueId) : null;
  const extraDef = isExtra
    ? getExtraById(activeDocumentId as ExtraInspectableId)
    : null;
  const isReframed = clueDef ? reframedClues.includes(clueDef.id) : false;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-modal)' as unknown as number,
        backgroundColor: 'rgba(5, 11, 18, 0.76)',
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
          width: 'min(95vw, 760px)',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderColor: 'rgba(232, 155, 72, 0.35)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '1rem 1.35rem',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <FileText size={17} color="var(--amber-sodium)" />
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600 }}>
              {clueDef
                ? t(clueDef.titleKey)
                : extraDef
                  ? t(extraDef.titleKey)
                  : t('deductions.cluesTab')}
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

        {/* Discovered Clues Quick Switcher Strip */}
        {discoveredClues.length > 1 && (
          <div
            style={{
              display: 'flex',
              gap: '0.4rem',
              padding: '0.65rem 1.35rem',
              borderBottom: '1px solid var(--border-subtle)',
              overflowX: 'auto',
            }}
          >
            {discoveredClues.map((cid) => {
              const active = activeDocumentId === cid;
              return (
                <button
                  key={cid}
                  type="button"
                  onClick={() => {
                    audioDirector.playUiClick('paper');
                    setActiveOverlay('inspect_doc', cid);
                  }}
                  className="mono"
                  style={{
                    padding: '0.28rem 0.65rem',
                    fontSize: '0.78rem',
                    borderRadius: '999px',
                    border: active
                      ? '1px solid var(--amber-sodium)'
                      : '1px solid var(--border-subtle)',
                    background: active
                      ? 'rgba(232, 155, 72, 0.16)'
                      : 'transparent',
                    color: active ? 'var(--warm-apt)' : 'var(--text-secondary)',
                    flexShrink: 0,
                  }}
                >
                  {cid}
                </button>
              );
            })}
          </div>
        )}

        {/* Document Body */}
        <div
          style={{
            padding: '1.35rem',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '1rem',
          }}
        >
          {clueDef && (
            <>
              <div
                style={{
                  fontSize: '0.8rem',
                  color: 'var(--text-secondary)',
                }}
              >
                {t(clueDef.locationKey)}
              </div>

              <div
                className="paper-sheet"
                style={{
                  padding: '1.15rem 1.3rem',
                  whiteSpace: 'pre-line',
                  fontSize: '0.96rem',
                  lineHeight: 1.78,
                }}
              >
                {t(clueDef.surfaceDocumentKey)}
              </div>

              {clueDef.secondaryDocumentKey && (
                <div
                  className="paper-sheet"
                  style={{
                    padding: '1.05rem 1.25rem',
                    whiteSpace: 'pre-line',
                    fontSize: '0.92rem',
                    lineHeight: 1.72,
                  }}
                >
                  {t(clueDef.secondaryDocumentKey)}
                </div>
              )}

              {isReframed && (
                <div
                  style={{
                    padding: '0.9rem 1.1rem',
                    borderRadius: 'var(--radius-md)',
                    background: 'rgba(167, 139, 250, 0.1)',
                    border: '1px solid rgba(167, 139, 250, 0.38)',
                  }}
                >
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      color: '#c4b5fd',
                      marginBottom: '0.3rem',
                    }}
                  >
                    {t('deductions.reframedBadge')}
                  </div>
                  <div
                    style={{
                      fontSize: '0.88rem',
                      lineHeight: 1.65,
                      color: 'var(--text-primary)',
                      whiteSpace: 'pre-line',
                    }}
                  >
                    {t(clueDef.reframeNoteKey)}
                  </div>
                </div>
              )}
            </>
          )}

          {extraDef && (
            <div
              className="paper-sheet"
              style={{
                padding: '1.15rem 1.3rem',
                whiteSpace: 'pre-line',
                fontSize: '0.96rem',
                lineHeight: 1.78,
              }}
            >
              {t(extraDef.bodyKey)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
