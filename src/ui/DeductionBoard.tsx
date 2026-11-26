import { useCallback, useEffect, useState, type RefObject } from 'react';
import { CheckCircle2, ClipboardList, FileText, X } from 'lucide-react';
import type { GameEngine } from '../engine/GameEngine';
import { audioDirector } from '../engine/AudioDirector';
import {
  CLUES_DATA,
  DEDUCTIONS_DATA,
  getCardById,
  useGameStore,
  useTranslation,
} from '../store/useGameStore';
import type { ClueCategory, DeductionId } from '../types/game';

interface DeductionBoardProps {
  engineRef: RefObject<GameEngine | null>;
}

interface ActiveSlotTarget {
  deductionId: DeductionId;
  slotId: string;
  category: ClueCategory;
}

export function DeductionBoard({ engineRef }: DeductionBoardProps) {
  const deductions = useGameStore((s) => s.worldState.deductions);
  const unlockedCardIds = useGameStore((s) => s.worldState.unlockedCardIds);
  const discoveredClues = useGameStore((s) => s.worldState.discoveredClues);
  const reframedClues = useGameStore((s) => s.worldState.reframedClues);
  const assignDeductionSlot = useGameStore((s) => s.assignDeductionSlot);
  const verifyDeduction = useGameStore((s) => s.verifyDeduction);
  const closeOverlay = useGameStore((s) => s.closeOverlay);
  const { t } = useTranslation();

  const [rightTab, setRightTab] = useState<'cards' | 'clues'>('cards');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [activeSlot, setActiveSlot] = useState<ActiveSlotTarget | null>(null);

  const handleClose = useCallback(() => {
    audioDirector.playUiClick('paper');
    closeOverlay();
    engineRef.current?.requestPointerLock();
  }, [closeOverlay, engineRef]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  const unlockedCards = DEDUCTIONS_DATA.cards.filter((c) =>
    unlockedCardIds.includes(c.id),
  );

  const handleSlotClick = (
    deductionId: DeductionId,
    slotId: string,
    category: ClueCategory,
    solved: boolean,
  ) => {
    if (solved) return;

    // If a matching card is already selected, assign it immediately
    if (selectedCardId) {
      const card = getCardById(selectedCardId);
      if (card && card.category === category) {
        audioDirector.playUiClick('card');
        assignDeductionSlot(deductionId, slotId, selectedCardId);
        setSelectedCardId(null);
        setActiveSlot(null);
        return;
      }
    }

    // Otherwise focus this slot to filter/highlight matching cards
    setActiveSlot((prev) =>
      prev?.deductionId === deductionId && prev?.slotId === slotId
        ? null
        : { deductionId, slotId, category },
    );
    setSelectedCardId(null);
    setRightTab('cards');
  };

  const handleCardClick = (cardId: string, category: ClueCategory) => {
    // If an active slot matches this card's category, assign directly
    if (activeSlot && activeSlot.category === category) {
      audioDirector.playUiClick('card');
      assignDeductionSlot(activeSlot.deductionId, activeSlot.slotId, cardId);
      setActiveSlot(null);
      setSelectedCardId(null);
      return;
    }

    audioDirector.playUiClick('card');
    setSelectedCardId((prev) => (prev === cardId ? null : cardId));
    setActiveSlot(null);
  };

  const handleVerify = (deductionId: DeductionId) => {
    const res = verifyDeduction(deductionId);
    if (res.solved) {
      audioDirector.playUiClick('unlock');
    } else {
      audioDirector.playUiClick('error');
    }
  };

  const visibleCards = activeSlot
    ? unlockedCards.filter((c) => c.category === activeSlot.category)
    : unlockedCards;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-modal)' as unknown as number,
        backgroundColor: 'rgba(5, 11, 18, 0.82)',
        backdropFilter: 'blur(9px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
      }}
    >
      <div
        className="glass-panel animate-fade-in"
        style={{
          width: 'min(97vw, 1180px)',
          height: 'min(92vh, 760px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderColor: 'rgba(232, 155, 72, 0.35)',
        }}
      >
        {/* Top Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '0.95rem 1.35rem',
            borderBottom: '1px solid var(--border-subtle)',
            gap: '1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <ClipboardList size={19} color="var(--amber-sodium)" />
            <div>
              <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600 }}>
                {t('deductions.title')}
              </h2>
              <div
                style={{
                  fontSize: '0.78rem',
                  color: 'var(--text-secondary)',
                  marginTop: '0.1rem',
                }}
              >
                {t('deductions.subtitle')}
              </div>
            </div>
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
              padding: '0.35rem',
              display: 'inline-flex',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={17} />
          </button>
        </div>

        {/* Two-Column Body */}
        <div
          style={{
            flex: 1,
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1.35fr) minmax(290px, 0.95fr)',
            overflow: 'hidden',
          }}
        >
          {/* Start Column: 3 Explicit Deduction Questions */}
          <div
            style={{
              padding: '1.1rem 1.3rem',
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem',
              borderInlineEnd: '1px solid var(--border-subtle)',
            }}
          >
            {DEDUCTIONS_DATA.deductions.map((def) => {
              const progress = deductions[def.id];
              const allFilled = def.slots.every((s) =>
                Boolean(progress.slots[s.id]),
              );

              return (
                <section
                  key={def.id}
                  style={{
                    padding: '1rem 1.1rem',
                    borderRadius: 'var(--radius-md)',
                    background: 'rgba(13, 24, 37, 0.72)',
                    border: progress.solved
                      ? '1px solid rgba(94, 169, 123, 0.5)'
                      : '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.75rem',
                  }}
                >
                  {/* Question Header */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: '0.75rem',
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontSize: '0.96rem',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                        }}
                      >
                        {t(def.questionKey)}
                      </div>
                      <div
                        style={{
                          fontSize: '0.79rem',
                          color: 'var(--text-secondary)',
                          marginTop: '0.2rem',
                        }}
                      >
                        {t(def.contextKey)}
                      </div>
                    </div>

                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem',
                        padding: '0.2rem 0.55rem',
                        borderRadius: '999px',
                        fontSize: '0.72rem',
                        fontWeight: 600,
                        flexShrink: 0,
                        background: progress.solved
                          ? 'rgba(94, 169, 123, 0.16)'
                          : 'rgba(234, 228, 216, 0.08)',
                        color: progress.solved
                          ? 'var(--success)'
                          : 'var(--text-muted)',
                      }}
                    >
                      {progress.solved && <CheckCircle2 size={13} />}
                      {progress.solved
                        ? t('deductions.solvedBadge')
                        : t('deductions.lockedBadge')}
                    </span>
                  </div>

                  {/* Color-Coded Slots */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns:
                        'repeat(auto-fit, minmax(175px, 1fr))',
                      gap: '0.55rem',
                    }}
                  >
                    {def.slots.map((slot) => {
                      const catMeta =
                        DEDUCTIONS_DATA.categories[slot.acceptedCategory];
                      const assignedId = progress.slots[slot.id];
                      const assignedCard = assignedId
                        ? getCardById(assignedId)
                        : undefined;
                      const isTarget =
                        activeSlot?.deductionId === def.id &&
                        activeSlot?.slotId === slot.id;
                      const selectedCardObj = selectedCardId
                        ? getCardById(selectedCardId)
                        : undefined;
                      const acceptsSelected =
                        !progress.solved &&
                        selectedCardObj?.category === slot.acceptedCategory;

                      return (
                        <div
                          key={slot.id}
                          style={{
                            position: 'relative',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '0.28rem',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: '0.72rem',
                              color: catMeta.color,
                            }}
                          >
                            <span>{t(slot.labelKey)}</span>
                            {!progress.solved && assignedId && (
                              <button
                                type="button"
                                onClick={() => {
                                  audioDirector.playUiClick('card');
                                  assignDeductionSlot(def.id, slot.id, null);
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  padding: 0,
                                  fontSize: '0.7rem',
                                  color: 'var(--text-muted)',
                                }}
                              >
                                {t('deductions.clearSlot')}
                              </button>
                            )}
                          </div>

                          <button
                            type="button"
                            data-testid={`deduction-slot-${slot.id}`}
                            disabled={progress.solved}
                            onClick={() =>
                              handleSlotClick(
                                def.id,
                                slot.id,
                                slot.acceptedCategory,
                                progress.solved,
                              )
                            }
                            style={{
                              textAlign: 'start',
                              minHeight: '3rem',
                              padding: '0.5rem 0.65rem',
                              borderRadius: 'var(--radius-sm)',
                              border: isTarget
                                ? `1.5px solid ${catMeta.color}`
                                : acceptsSelected
                                  ? `1.5px dashed ${catMeta.color}`
                                  : `1px solid ${catMeta.color}55`,
                              background: assignedCard
                                ? `${catMeta.color}1c`
                                : isTarget
                                  ? `${catMeta.color}14`
                                  : 'rgba(7, 15, 24, 0.72)',
                              color: assignedCard
                                ? 'var(--text-primary)'
                                : 'var(--text-muted)',
                              fontSize: '0.82rem',
                              fontWeight: assignedCard ? 500 : 400,
                              cursor: progress.solved ? 'default' : 'pointer',
                            }}
                          >
                            {assignedCard
                              ? t(assignedCard.labelKey)
                              : t('deductions.selectCardPrompt')}
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Grouped Verify Button & Grounded Feedback */}
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.75rem',
                      marginTop: '0.15rem',
                    }}
                  >
                    <div
                      style={{
                        flex: 1,
                        fontSize: '0.8rem',
                        lineHeight: 1.5,
                        color: progress.solved
                          ? 'var(--success)'
                          : progress.lastFeedbackKey
                            ? 'var(--warm-apt)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {progress.lastFeedbackKey
                        ? t(progress.lastFeedbackKey)
                        : ''}
                    </div>

                    {!progress.solved && (
                      <button
                        type="button"
                        data-testid={`deduction-verify-${def.id}`}
                        disabled={!allFilled}
                        onClick={() => handleVerify(def.id)}
                        style={{
                          padding: '0.48rem 1rem',
                          fontSize: '0.84rem',
                          fontWeight: 600,
                          borderRadius: 'var(--radius-sm)',
                          border: allFilled
                            ? '1px solid var(--amber-sodium)'
                            : '1px solid var(--border-subtle)',
                          background: allFilled
                            ? 'linear-gradient(135deg, var(--warm-apt), var(--amber-sodium))'
                            : 'rgba(234, 228, 216, 0.06)',
                          color: allFilled ? '#130d07' : 'var(--text-muted)',
                          cursor: allFilled ? 'pointer' : 'not-allowed',
                          flexShrink: 0,
                        }}
                      >
                        {t('deductions.verifyButton')}
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>

          {/* End Column: Evidence Deck & Clue Log */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              background: 'rgba(7, 14, 22, 0.52)',
            }}
          >
            {/* Right column tabs */}
            <div
              style={{
                display: 'flex',
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <button
                type="button"
                onClick={() => setRightTab('cards')}
                style={{
                  flex: 1,
                  padding: '0.72rem',
                  fontSize: '0.84rem',
                  fontWeight: rightTab === 'cards' ? 600 : 400,
                  background:
                    rightTab === 'cards'
                      ? 'rgba(232, 155, 72, 0.1)'
                      : 'transparent',
                  border: 'none',
                  borderBottom:
                    rightTab === 'cards'
                      ? '2px solid var(--amber-sodium)'
                      : '2px solid transparent',
                  color:
                    rightTab === 'cards'
                      ? 'var(--warm-apt)'
                      : 'var(--text-secondary)',
                }}
              >
                {t('deductions.boardTab')} ({unlockedCards.length})
              </button>

              <button
                type="button"
                onClick={() => setRightTab('clues')}
                style={{
                  flex: 1,
                  padding: '0.72rem',
                  fontSize: '0.84rem',
                  fontWeight: rightTab === 'clues' ? 600 : 400,
                  background:
                    rightTab === 'clues'
                      ? 'rgba(232, 155, 72, 0.1)'
                      : 'transparent',
                  border: 'none',
                  borderBottom:
                    rightTab === 'clues'
                      ? '2px solid var(--amber-sodium)'
                      : '2px solid transparent',
                  color:
                    rightTab === 'clues'
                      ? 'var(--warm-apt)'
                      : 'var(--text-secondary)',
                }}
              >
                {t('deductions.cluesTab')} ({discoveredClues.length}/7)
              </button>
            </div>

            {rightTab === 'cards' ? (
              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '0.9rem 1rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.55rem',
                }}
              >
                {/* Active slot category filter indicator */}
                {activeSlot && (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '0.4rem 0.65rem',
                      borderRadius: 'var(--radius-sm)',
                      background: `${DEDUCTIONS_DATA.categories[activeSlot.category].color}18`,
                      border: `1px solid ${DEDUCTIONS_DATA.categories[activeSlot.category].color}55`,
                      fontSize: '0.76rem',
                      color:
                        DEDUCTIONS_DATA.categories[activeSlot.category].color,
                    }}
                  >
                    <span>
                      {t(
                        DEDUCTIONS_DATA.categories[activeSlot.category]
                          .labelKey,
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveSlot(null)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'inherit',
                        fontSize: '0.72rem',
                      }}
                    >
                      ×
                    </button>
                  </div>
                )}

                {visibleCards.map((card) => {
                  const catMeta = DEDUCTIONS_DATA.categories[card.category];
                  const isSelected = selectedCardId === card.id;

                  return (
                    <button
                      key={card.id}
                      type="button"
                      data-testid={`deduction-card-${card.id}`}
                      onClick={() => handleCardClick(card.id, card.category)}
                      style={{
                        textAlign: 'start',
                        padding: '0.68rem 0.8rem',
                        borderRadius: 'var(--radius-md)',
                        border: isSelected
                          ? `1.5px solid ${catMeta.color}`
                          : `1px solid ${catMeta.color}44`,
                        borderInlineStart: `4px solid ${catMeta.color}`,
                        background: isSelected
                          ? `${catMeta.color}22`
                          : 'rgba(16, 28, 42, 0.85)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.22rem',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '0.4rem',
                        }}
                      >
                        <span
                          style={{
                            fontSize: '0.86rem',
                            fontWeight: 600,
                            color: 'var(--text-primary)',
                          }}
                        >
                          {t(card.labelKey)}
                        </span>
                        <span
                          style={{
                            fontSize: '0.68rem',
                            color: catMeta.color,
                            flexShrink: 0,
                          }}
                        >
                          {t(catMeta.labelKey)}
                        </span>
                      </div>
                      <span
                        style={{
                          fontSize: '0.76rem',
                          color: 'var(--text-secondary)',
                          lineHeight: 1.45,
                        }}
                      >
                        {t(card.detailKey)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              /* Discovered Clues Log: Surface vs Reframed */
              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '0.9rem 1rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.7rem',
                }}
              >
                {CLUES_DATA.clues
                  .filter((c) => discoveredClues.includes(c.id))
                  .map((clue) => {
                    const isReframed = reframedClues.includes(clue.id);
                    return (
                      <div
                        key={clue.id}
                        style={{
                          padding: '0.8rem 0.9rem',
                          borderRadius: 'var(--radius-md)',
                          background: 'rgba(16, 28, 42, 0.8)',
                          border: isReframed
                            ? '1px solid rgba(167, 139, 250, 0.45)'
                            : '1px solid var(--border-subtle)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.35rem',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '0.5rem',
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.4rem',
                              fontSize: '0.86rem',
                              fontWeight: 600,
                            }}
                          >
                            <FileText size={13} color="var(--amber-sodium)" />
                            {t(clue.titleKey)}
                          </span>
                          <span
                            className="mono"
                            style={{
                              fontSize: '0.72rem',
                              color: 'var(--text-muted)',
                            }}
                          >
                            {clue.id}
                          </span>
                        </div>

                        <div
                          style={{
                            fontSize: '0.78rem',
                            color: 'var(--text-secondary)',
                            lineHeight: 1.5,
                          }}
                        >
                          {t(clue.surfaceSummaryKey)}
                        </div>

                        {isReframed && (
                          <div
                            style={{
                              marginTop: '0.25rem',
                              paddingTop: '0.4rem',
                              borderTop: '1px dashed rgba(167, 139, 250, 0.35)',
                              fontSize: '0.79rem',
                              color: '#c4b5fd',
                              lineHeight: 1.5,
                            }}
                          >
                            {t(clue.reframeSummaryKey)}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
