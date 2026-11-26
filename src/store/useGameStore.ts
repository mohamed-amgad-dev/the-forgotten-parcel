import { create } from 'zustand';
import cluesJson from '../data/clues.json' with { type: 'json' };
import deductionsJson from '../data/deductions.json' with { type: 'json' };
import arLocale from '../data/locales/ar.json' with { type: 'json' };
import enLocale from '../data/locales/en.json' with { type: 'json' };
import type {
  ClueDefinition,
  ClueId,
  CluesDataFile,
  CodeDiscoveryPath,
  CoopChatMessage,
  CoopWorldPing,
  DeductionCardDefinition,
  DeductionDefinition,
  DeductionId,
  DeductionProgress,
  DeductionsDataFile,
  DeductionVerificationResult,
  DispatchGameEventOptions,
  DispatchResult,
  EpilogueChoice,
  ExtraInspectableDefinition,
  ExtraInspectableId,
  GameAct,
  GameEvent,
  GameSettings,
  HoveredInteractable,
  InspectableId,
  Language,
  OverlayType,
  PlayerSnapshot,
  PlayerZone,
  QualityTier,
  RadioStationFreq,
  SerializableWorldState,
  SessionMeta,
  SurfaceType,
  ToastNotification,
} from '../types/game';

/* -------------------------------------------------------------------------- */
/* Co-op Constants & Network Event Hook                                       */
/* -------------------------------------------------------------------------- */

export const COOP_PLAYER_COLORS = [
  '#e89b48',
  '#58a6c8',
  '#a78bfa',
  '#68b88a',
] as const;

export const COOP_MAX_PLAYERS = 4;
const MAX_CHAT_MESSAGES = 40;
const MAX_WORLD_PINGS = 8;

export type CoopEventSender = (
  event: GameEvent,
  nextWorld: SerializableWorldState,
  actorId: string,
  actorName: string,
) => void;

let registeredCoopEventSender: CoopEventSender | null = null;

/**
 * Registers the active network transport sender (e.g. CoopManager).
 * Returns an unregister function for clean teardown.
 */
export function registerCoopEventSender(
  fn: CoopEventSender | null,
): () => void {
  registeredCoopEventSender = fn;
  return () => {
    if (registeredCoopEventSender === fn) {
      registeredCoopEventSender = null;
    }
  };
}

/* -------------------------------------------------------------------------- */
/* Typed Static Data & Localization Helpers                                   */
/* -------------------------------------------------------------------------- */

export const CLUES_DATA = cluesJson as CluesDataFile;
export const DEDUCTIONS_DATA = deductionsJson as DeductionsDataFile;
export const ROOM_CODE = CLUES_DATA.roomCode;

const LOCALES: Record<Language, Record<string, unknown>> = {
  ar: arLocale as Record<string, unknown>,
  en: enLocale as Record<string, unknown>,
};

function resolveLocalePath(
  dict: Record<string, unknown>,
  key: string,
): string | null {
  const parts = key.split('.');
  let current: unknown = dict;
  for (const part of parts) {
    if (
      current &&
      typeof current === 'object' &&
      part in (current as Record<string, unknown>)
    ) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return null;
    }
  }
  return typeof current === 'string' ? current : null;
}

/**
 * Translate a dot-separated locale key for the given language (or active store language).
 * Falls back gracefully to English, then to the raw key.
 */
export function t(key: string, lang?: Language): string {
  const activeLang = lang ?? useGameStore.getState().settings.language;
  const primary = resolveLocalePath(LOCALES[activeLang], key);
  if (primary !== null) return primary;
  if (activeLang !== 'en') {
    const fallback = resolveLocalePath(LOCALES.en, key);
    if (fallback !== null) return fallback;
  }
  return key;
}

/**
 * Atomic React hook for translations — re-renders only when language changes.
 */
export function useTranslation(): {
  lang: Language;
  dir: 'rtl' | 'ltr';
  t: (key: string) => string;
} {
  const lang = useGameStore((s) => s.settings.language);
  return {
    lang,
    dir: lang === 'ar' ? 'rtl' : 'ltr',
    t: (key: string) => t(key, lang),
  };
}

export function getClueById(id: ClueId): ClueDefinition {
  const found = CLUES_DATA.clues.find((c) => c.id === id);
  if (!found) {
    throw new Error(`Unknown clue ID: ${id}`);
  }
  return found;
}

export function getExtraById(
  id: ExtraInspectableId,
): ExtraInspectableDefinition {
  const found = CLUES_DATA.extras.find((e) => e.id === id);
  if (!found) {
    throw new Error(`Unknown extra inspectable ID: ${id}`);
  }
  return found;
}

export function getDeductionById(id: DeductionId): DeductionDefinition {
  const found = DEDUCTIONS_DATA.deductions.find((d) => d.id === id);
  if (!found) {
    throw new Error(`Unknown deduction ID: ${id}`);
  }
  return found;
}

export function getCardById(id: string): DeductionCardDefinition | undefined {
  return DEDUCTIONS_DATA.cards.find((c) => c.id === id);
}

export function canOpenParcelOnDesk(world: SerializableWorldState): boolean {
  return (
    world.studyDoorUnlocked &&
    world.deductions.D3.solved &&
    !world.parcelOpened
  );
}

/* -------------------------------------------------------------------------- */
/* Pure World State Helpers & Deterministic Event Reducer                     */
/* -------------------------------------------------------------------------- */

const ACT_ORDER: Record<GameAct, number> = {
  BOOT: 0,
  TITLE: 1,
  ACT_1: 2,
  ACT_2: 3,
  ACT_3: 4,
  TWIST: 5,
  EPILOGUE: 6,
};

function promoteAct(current: GameAct, candidate: GameAct): GameAct {
  return ACT_ORDER[candidate] > ACT_ORDER[current] ? candidate : current;
}

function addUnique<T>(list: readonly T[], ...items: T[]): T[] {
  const next = [...list];
  for (const item of items) {
    if (!next.includes(item)) {
      next.push(item);
    }
  }
  return next;
}

function computeCodeDiscoveryPaths(
  discoveredClues: readonly ClueId[],
  tunedStations: readonly RadioStationFreq[],
): CodeDiscoveryPath[] {
  const paths: CodeDiscoveryPath[] = [];
  if (
    discoveredClues.includes('C1') &&
    discoveredClues.includes('C3') &&
    discoveredClues.includes('C4')
  ) {
    paths.push('dates_c1_c3_c4');
  }
  if (tunedStations.includes('94.7')) {
    paths.push('dtmf_947');
  }
  if (discoveredClues.includes('C4') && tunedStations.includes('103.3')) {
    paths.push('tape_1033');
  }
  return paths;
}

function computeTensionLevel(world: SerializableWorldState): number {
  switch (world.act) {
    case 'BOOT':
    case 'TITLE':
      return 0.05;
    case 'ACT_1':
      return Math.min(0.28, 0.1 + world.discoveredClues.length * 0.045);
    case 'ACT_2': {
      const base = 0.38;
      const d1Bonus = world.deductions.D1.solved ? 0.08 : 0;
      const radioBonus = world.radioTunedStations.length * 0.07;
      const tapeBonus = world.parcelTapePeeled ? 0.08 : 0;
      return Math.min(0.68, base + d1Bonus + radioBonus + tapeBonus);
    }
    case 'ACT_3': {
      const base = 0.72;
      const tapeBonus = world.parcelTapePeeled ? 0.08 : 0;
      const c7Bonus = world.discoveredClues.includes('C7') ? 0.08 : 0;
      const d3Bonus = world.deductions.D3.solved ? 0.07 : 0;
      return Math.min(0.95, base + tapeBonus + c7Bonus + d3Bonus);
    }
    case 'TWIST':
      return 1.0;
    case 'EPILOGUE':
      return 0.15;
  }
}

export function createInitialDeductions(): Record<
  DeductionId,
  DeductionProgress
> {
  const map = {} as Record<DeductionId, DeductionProgress>;
  for (const def of DEDUCTIONS_DATA.deductions) {
    const slots: Record<string, string | null> = {};
    for (const slot of def.slots) {
      slots[slot.id] = null;
    }
    map[def.id] = {
      slots,
      solved: false,
      attempts: 0,
      lastFeedbackKey: null,
    };
  }
  return map;
}

export function createInitialWorldState(
  startAct: GameAct = 'BOOT',
): SerializableWorldState {
  const starterCards = DEDUCTIONS_DATA.cards
    .filter((c) => c.starter)
    .map((c) => c.id);

  const base: SerializableWorldState = {
    act: startAct,
    tensionLevel: 0.05,
    discoveredClues: [],
    inspectedExtras: [],
    reframedClues: [],
    unlockedCardIds: starterCards,
    parcelTapePeeled: false,
    parcelOpened: false,
    radioFrequency: 93.8,
    radioTunedStations: [],
    codeDiscoveryPaths: [],
    buildingGateOpened: false,
    apartmentDoorEntered: false,
    studyDoorUnlocked: false,
    deductions: createInitialDeductions(),
    twistSilenceStartedAt: null,
    twistSilenceComplete: false,
    epilogueChoice: null,
    eventSeq: 0,
  };
  base.tensionLevel = computeTensionLevel(base);
  return base;
}

export function createInitialSessionMeta(
  localPlayerId = 'karim-local',
  localPlayerName = 'Karim',
): SessionMeta {
  const safeName = localPlayerName.trim() || 'Karim';
  return {
    mode: 'solo',
    roomCode: null,
    localPlayerId,
    localPlayerName: safeName,
    isHost: true,
    maxPlayers: COOP_MAX_PLAYERS,
    connectionStatus: 'idle',
    transportMode: 'none',
    errorMessage: null,
    voiceEnabled: false,
    micMuted: false,
    players: {
      [localPlayerId]: {
        id: localPlayerId,
        name: safeName,
        zone: 'exterior',
        position: [0, 1.65, 9],
        yaw: 0,
        pitch: 0,
        flashlightOn: true,
        flashlightDir: [0, 0, -1],
        color: COOP_PLAYER_COLORS[0],
        isHost: true,
        isLocal: true,
        isSpeaking: false,
        lastUpdated: Date.now(),
      },
    },
  };
}

function finalizeWorld(
  draft: SerializableWorldState,
): SerializableWorldState {
  const codeDiscoveryPaths = computeCodeDiscoveryPaths(
    draft.discoveredClues,
    draft.radioTunedStations,
  );
  const next: SerializableWorldState = {
    ...draft,
    codeDiscoveryPaths,
    eventSeq: draft.eventSeq + 1,
  };
  next.tensionLevel = computeTensionLevel(next);
  return next;
}

export function reduceWorldState(
  world: SerializableWorldState,
  event: GameEvent,
): { nextWorld: SerializableWorldState; result: DispatchResult } {
  switch (event.type) {
    case 'ENTER_SQUARE': {
      const next = finalizeWorld({
        ...world,
        act: promoteAct(world.act, 'ACT_1'),
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'DISCOVER_CLUE': {
      const def = getClueById(event.clueId);
      const isNew = !world.discoveredClues.includes(event.clueId);
      const discoveredClues = addUnique(world.discoveredClues, event.clueId);

      let unlockedCardIds = addUnique(
        world.unlockedCardIds,
        ...def.unlocksCardIds,
      );

      // If tape was already peeled and player now discovers C4, also unlock father link
      if (
        world.parcelTapePeeled &&
        discoveredClues.includes('C4')
      ) {
        unlockedCardIds = addUnique(unlockedCardIds, 'card_id_father');
      }

      // If C1 + C3 + C4 are all discovered, ensure 1411 card is available via dates path
      if (
        discoveredClues.includes('C1') &&
        discoveredClues.includes('C3') &&
        discoveredClues.includes('C4')
      ) {
        unlockedCardIds = addUnique(
          unlockedCardIds,
          'card_time_nov14',
          'card_code_1411',
        );
      }

      let reframedClues = world.reframedClues;
      if (world.parcelOpened || world.act === 'TWIST' || world.act === 'EPILOGUE') {
        reframedClues = addUnique(reframedClues, event.clueId);
      }

      let nextAct = world.act;
      if (event.clueId === 'C4' || event.clueId === 'C5') {
        nextAct = promoteAct(nextAct, 'ACT_2');
      } else if (event.clueId === 'C6' || event.clueId === 'C7') {
        nextAct = promoteAct(nextAct, 'ACT_3');
      }

      const next = finalizeWorld({
        ...world,
        act: nextAct,
        discoveredClues,
        reframedClues,
        unlockedCardIds,
      });

      return {
        nextWorld: next,
        result: {
          accepted: true,
          eventSeq: next.eventSeq,
          toast: isNew
            ? {
                titleKey: 'toasts.newClue',
                bodyKey: def.titleKey,
                tone: 'clue',
              }
            : undefined,
        },
      };
    }

    case 'INSPECT_EXTRA': {
      const extra = getExtraById(event.extraId);
      const inspectedExtras = addUnique(world.inspectedExtras, event.extraId);
      let unlockedCardIds = extra.unlocksCardIds
        ? addUnique(world.unlockedCardIds, ...extra.unlocksCardIds)
        : world.unlockedCardIds;

      // Also discover linked clue C6/C7 if inspecting karim_box or eviction_notice in N5
      let discoveredClues = world.discoveredClues;
      if (event.extraId === 'karim_box' && !discoveredClues.includes('C6')) {
        const c6 = getClueById('C6');
        discoveredClues = addUnique(discoveredClues, 'C6');
        unlockedCardIds = addUnique(unlockedCardIds, ...c6.unlocksCardIds);
      } else if (
        event.extraId === 'eviction_notice' &&
        !discoveredClues.includes('C7')
      ) {
        const c7 = getClueById('C7');
        discoveredClues = addUnique(discoveredClues, 'C7');
        unlockedCardIds = addUnique(unlockedCardIds, ...c7.unlocksCardIds);
      }

      const next = finalizeWorld({
        ...world,
        inspectedExtras,
        discoveredClues,
        unlockedCardIds,
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'PEEL_PARCEL_TAPE': {
      if (world.parcelTapePeeled) {
        return {
          nextWorld: world,
          result: { accepted: false, eventSeq: world.eventSeq },
        };
      }
      const c1 = getClueById('C1');
      const discoveredClues = addUnique(world.discoveredClues, 'C1');
      const reframedClues = addUnique(world.reframedClues, 'C1');
      let unlockedCardIds = addUnique(
        world.unlockedCardIds,
        ...c1.unlocksCardIds,
        ...(c1.reframeUnlocksCardIds ?? []),
      );
      if (discoveredClues.includes('C4')) {
        unlockedCardIds = addUnique(unlockedCardIds, 'card_id_father');
      }

      const next = finalizeWorld({
        ...world,
        parcelTapePeeled: true,
        discoveredClues,
        reframedClues,
        unlockedCardIds,
      });

      return {
        nextWorld: next,
        result: {
          accepted: true,
          eventSeq: next.eventSeq,
          toast: {
            titleKey: 'toasts.tapePeeled',
            bodyKey: 'clues.C1.reframeSummary',
            tone: 'reframe',
          },
        },
      };
    }

    case 'SET_RADIO_FREQUENCY': {
      const clamped = Math.round(Math.max(88.0, Math.min(108.0, event.frequency)) * 10) / 10;
      if (clamped === world.radioFrequency) {
        return {
          nextWorld: world,
          result: { accepted: false, eventSeq: world.eventSeq },
        };
      }
      const next = finalizeWorld({
        ...world,
        radioFrequency: clamped,
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'TUNE_RADIO_STATION': {
      const isNewStation = !world.radioTunedStations.includes(event.station);
      const radioTunedStations = addUnique(
        world.radioTunedStations,
        event.station,
      );
      const discoveredClues = addUnique(world.discoveredClues, 'C5');
      const stationCards =
        event.station === '94.7'
          ? ['card_time_1135', 'card_code_0947', 'card_code_1411']
          : ['card_code_1033', 'card_time_nov14', 'card_code_1411'];
      const unlockedCardIds = addUnique(
        world.unlockedCardIds,
        ...stationCards,
      );

      const next = finalizeWorld({
        ...world,
        act: promoteAct(world.act, 'ACT_2'),
        discoveredClues,
        radioTunedStations,
        unlockedCardIds,
      });

      return {
        nextWorld: next,
        result: {
          accepted: true,
          eventSeq: next.eventSeq,
          toast: isNewStation
            ? {
                titleKey: 'toasts.stationLocked',
                bodyKey:
                  event.station === '94.7'
                    ? 'codePaths.dtmf.title'
                    : 'codePaths.tape.title',
                tone: 'clue',
              }
            : undefined,
        },
      };
    }

    case 'OPEN_BUILDING_GATE': {
      if (world.buildingGateOpened) {
        return {
          nextWorld: world,
          result: { accepted: false, eventSeq: world.eventSeq },
        };
      }
      const next = finalizeWorld({
        ...world,
        buildingGateOpened: true,
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'ENTER_APARTMENT': {
      const next = finalizeWorld({
        ...world,
        apartmentDoorEntered: true,
        act: promoteAct(world.act, 'ACT_2'),
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'SUBMIT_KEYPAD_CODE': {
      const cleaned = event.code.trim();
      if (cleaned !== ROOM_CODE) {
        return {
          nextWorld: world,
          result: {
            accepted: false,
            eventSeq: world.eventSeq,
            keypadUnlocked: false,
          },
        };
      }
      const c6 = getClueById('C6');
      const discoveredClues = addUnique(world.discoveredClues, 'C6');
      const unlockedCardIds = addUnique(
        world.unlockedCardIds,
        'card_code_1411',
        'card_time_nov14',
        ...c6.unlocksCardIds,
      );

      const next = finalizeWorld({
        ...world,
        studyDoorUnlocked: true,
        act: promoteAct(world.act, 'ACT_3'),
        discoveredClues,
        unlockedCardIds,
      });

      return {
        nextWorld: next,
        result: {
          accepted: true,
          eventSeq: next.eventSeq,
          keypadUnlocked: true,
          toast: {
            titleKey: 'toasts.doorUnlocked',
            bodyKey: 'keypad.unlocked',
            tone: 'clue',
          },
        },
      };
    }

    case 'ASSIGN_DEDUCTION_SLOT': {
      const progress = world.deductions[event.deductionId];
      if (!progress || progress.solved) {
        return {
          nextWorld: world,
          result: { accepted: false, eventSeq: world.eventSeq },
        };
      }

      const def = getDeductionById(event.deductionId);
      const slotDef = def.slots.find((s) => s.id === event.slotId);
      if (!slotDef) {
        return {
          nextWorld: world,
          result: { accepted: false, eventSeq: world.eventSeq },
        };
      }

      if (event.cardId !== null) {
        const card = getCardById(event.cardId);
        if (
          !card ||
          card.category !== slotDef.acceptedCategory ||
          !world.unlockedCardIds.includes(event.cardId)
        ) {
          return {
            nextWorld: world,
            result: { accepted: false, eventSeq: world.eventSeq },
          };
        }
      }

      const nextProgress: DeductionProgress = {
        ...progress,
        slots: {
          ...progress.slots,
          [event.slotId]: event.cardId,
        },
        lastFeedbackKey: null,
      };

      const next = finalizeWorld({
        ...world,
        deductions: {
          ...world.deductions,
          [event.deductionId]: nextProgress,
        },
      });

      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'VERIFY_DEDUCTION': {
      const progress = world.deductions[event.deductionId];
      const def = getDeductionById(event.deductionId);

      if (progress.solved) {
        return {
          nextWorld: world,
          result: {
            accepted: true,
            eventSeq: world.eventSeq,
            verification: {
              complete: true,
              solved: true,
              feedbackKey: def.solvedNoteKey,
            },
          },
        };
      }

      // Grouped Verification Rule: refuse to validate until EVERY slot is filled
      const allFilled = def.slots.every(
        (slot) => Boolean(progress.slots[slot.id]),
      );
      if (!allFilled) {
        const nextProgress: DeductionProgress = {
          ...progress,
          lastFeedbackKey: 'deductions.incompleteHint',
        };
        const next = finalizeWorld({
          ...world,
          deductions: {
            ...world.deductions,
            [event.deductionId]: nextProgress,
          },
        });
        return {
          nextWorld: next,
          result: {
            accepted: false,
            eventSeq: next.eventSeq,
            verification: {
              complete: false,
              solved: false,
              feedbackKey: 'deductions.incompleteHint',
            },
          },
        };
      }

      const allCorrect = def.slots.every(
        (slot) => progress.slots[slot.id] === slot.correctCardId,
      );

      if (allCorrect) {
        const nextProgress: DeductionProgress = {
          ...progress,
          solved: true,
          attempts: progress.attempts + 1,
          lastFeedbackKey: def.solvedNoteKey,
        };

        let nextAct = world.act;
        if (event.deductionId === 'D1') {
          nextAct = promoteAct(nextAct, 'ACT_2');
        }

        const next = finalizeWorld({
          ...world,
          act: nextAct,
          deductions: {
            ...world.deductions,
            [event.deductionId]: nextProgress,
          },
        });

        return {
          nextWorld: next,
          result: {
            accepted: true,
            eventSeq: next.eventSeq,
            verification: {
              complete: true,
              solved: true,
              feedbackKey: def.solvedNoteKey,
            },
            toast: {
              titleKey: 'toasts.deductionSolved',
              bodyKey: def.questionKey,
              tone: 'clue',
            },
          },
        };
      }

      // Grounded human mismatch hint — never per-slot green/red indicators
      let feedbackKey = def.defaultMismatchKey;
      for (const rule of def.mismatchRules) {
        const matched = rule.slotId
          ? progress.slots[rule.slotId] === rule.cardId
          : Object.values(progress.slots).includes(rule.cardId);
        if (matched) {
          feedbackKey = rule.feedbackKey;
          break;
        }
      }

      const nextProgress: DeductionProgress = {
        ...progress,
        attempts: progress.attempts + 1,
        lastFeedbackKey: feedbackKey,
      };

      const next = finalizeWorld({
        ...world,
        deductions: {
          ...world.deductions,
          [event.deductionId]: nextProgress,
        },
      });

      return {
        nextWorld: next,
        result: {
          accepted: false,
          eventSeq: next.eventSeq,
          verification: {
            complete: true,
            solved: false,
            feedbackKey,
          },
        },
      };
    }

    case 'BEGIN_OPEN_PARCEL': {
      if (!canOpenParcelOnDesk(world)) {
        return {
          nextWorld: world,
          result: {
            accepted: false,
            eventSeq: world.eventSeq,
            toast: {
              titleKey: 'toasts.solveD3First',
              tone: 'warning',
            },
          },
        };
      }

      const allClueIds: ClueId[] = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'];
      const discoveredClues = addUnique(world.discoveredClues, 'C7');
      const reframedClues = addUnique(world.reframedClues, ...allClueIds);

      const next = finalizeWorld({
        ...world,
        act: promoteAct(world.act, 'TWIST'),
        parcelOpened: true,
        parcelTapePeeled: true,
        discoveredClues,
        reframedClues,
        twistSilenceStartedAt: event.timestamp,
        twistSilenceComplete: false,
      });

      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'COMPLETE_TWIST_SILENCE': {
      if (world.twistSilenceComplete) {
        return {
          nextWorld: world,
          result: { accepted: false, eventSeq: world.eventSeq },
        };
      }
      const next = finalizeWorld({
        ...world,
        twistSilenceComplete: true,
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'ENTER_EPILOGUE': {
      if (!world.parcelOpened) {
        return {
          nextWorld: world,
          result: { accepted: false, eventSeq: world.eventSeq },
        };
      }
      const next = finalizeWorld({
        ...world,
        act: promoteAct(world.act, 'EPILOGUE'),
        twistSilenceComplete: true,
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'CHOOSE_EPILOGUE': {
      const next = finalizeWorld({
        ...world,
        act: promoteAct(world.act, 'EPILOGUE'),
        epilogueChoice: event.choice,
      });
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }

    case 'RESET_WORLD': {
      const next = createInitialWorldState('TITLE');
      return {
        nextWorld: next,
        result: { accepted: true, eventSeq: next.eventSeq },
      };
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Zustand Store Definition                                                   */
/* -------------------------------------------------------------------------- */

let toastCounter = 0;

function syncDocumentLanguage(lang: Language): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }
}

export interface GameStoreState {
  /* Serializable shared world truth (Phase 2 co-op sync boundary) */
  worldState: SerializableWorldState;
  sessionMeta: SessionMeta;

  /* Local client & UI lane (never replicated across co-op peers) */
  activeOverlay: OverlayType;
  activeDocumentId: InspectableId | null;
  hoveredInteractable: HoveredInteractable | null;
  flashlightOn: boolean;
  playerZone: PlayerZone;
  currentSurface: SurfaceType;
  pointerLocked: boolean;
  audioUnlocked: boolean;
  shaderCompiled: boolean;
  qualityTier: QualityTier;
  toastNotification: ToastNotification | null;
  settings: GameSettings;

  /* Co-op communication & ephemeral world ping lane (isolated from 60 FPS loop) */
  chatMessages: CoopChatMessage[];
  worldPings: CoopWorldPing[];
  chatInputOpen: boolean;

  /* Core deterministic dispatcher */
  dispatchGameEvent: (
    event: GameEvent,
    actorId?: string,
    options?: DispatchGameEventOptions,
  ) => DispatchResult;

  /* Ergonomic gameplay actions (delegate to dispatchGameEvent) */
  setShaderCompiled: (compiled: boolean) => void;
  enterSquare: () => void;
  discoverClue: (clueId: ClueId) => DispatchResult;
  inspectExtra: (extraId: ExtraInspectableId) => DispatchResult;
  peelParcelTape: () => DispatchResult;
  setRadioFrequency: (frequency: number) => void;
  recordRadioStation: (station: RadioStationFreq) => DispatchResult;
  openBuildingGate: () => void;
  enterApartment: () => void;
  submitKeypadCode: (code: string) => boolean;
  assignDeductionSlot: (
    deductionId: DeductionId,
    slotId: string,
    cardId: string | null,
  ) => void;
  verifyDeduction: (deductionId: DeductionId) => DeductionVerificationResult;
  openParcelOnDesk: () => DispatchResult;
  completeTwistSilence: () => void;
  enterEpilogue: () => void;
  chooseEpilogue: (choice: Exclude<EpilogueChoice, null>) => void;

  /* Local UI / player / settings actions */
  setActiveOverlay: (
    overlay: OverlayType,
    documentId?: InspectableId | null,
  ) => void;
  closeOverlay: () => void;
  setHoveredInteractable: (item: HoveredInteractable | null) => void;
  toggleFlashlight: (force?: boolean) => void;
  setPlayerZone: (zone: PlayerZone) => void;
  setCurrentSurface: (surface: SurfaceType) => void;
  setPointerLocked: (locked: boolean) => void;
  setAudioUnlocked: (unlocked: boolean) => void;
  setQualityTier: (tier: QualityTier) => void;
  updateSettings: (partial: Partial<GameSettings>) => void;
  setLanguage: (lang: Language) => void;
  showToast: (toast: Omit<ToastNotification, 'id' | 'createdAt'>) => void;
  clearToast: () => void;
  resetGame: () => void;

  /* Phase 2 co-op hooks (safe no-ops / local-only in solo mode) */
  applyWorldSnapshot: (snapshot: SerializableWorldState) => void;
  upsertPlayerSnapshot: (snapshot: PlayerSnapshot) => void;
  removePlayerSnapshot: (playerId: string) => void;
  setSessionMetaPartial: (partial: Partial<SessionMeta>) => void;
  setLocalPlayerName: (name: string) => void;
  addChatMessage: (message: CoopChatMessage) => void;
  addWorldPing: (ping: CoopWorldPing) => void;
  pruneExpiredPings: (now?: number) => void;
  setChatInputOpen: (open: boolean) => void;
  applyRemoteWorldEvent: (
    event: GameEvent,
    actorId: string,
    actorName: string,
    snapshot?: SerializableWorldState,
  ) => DispatchResult;
  resetSessionToSolo: () => void;
  updateLocalPlayerPose: (
    position: [number, number, number],
    yaw: number,
    pitch: number,
    flashlightDir: [number, number, number],
  ) => void;
  qaPrepareClimaxState: () => void;
}

const DEFAULT_SETTINGS: GameSettings = {
  fov: 70,
  mouseSensitivity: 1.0,
  headBobEnabled: true,
  masterVolume: 0.85,
  language: 'ar',
};

function getRemoteFallbackToast(
  event: GameEvent,
  actorName?: string,
): Omit<ToastNotification, 'id' | 'createdAt'> | undefined {
  switch (event.type) {
    case 'OPEN_BUILDING_GATE':
      return {
        titleKey: 'coop.toasts.openedGate',
        tone: 'info',
        actorName,
      };
    case 'ENTER_APARTMENT':
      return {
        titleKey: 'coop.toasts.enteredApartment',
        tone: 'info',
        actorName,
      };
    case 'BEGIN_OPEN_PARCEL':
      return {
        titleKey: 'coop.toasts.openedParcel',
        tone: 'reframe',
        actorName,
      };
    case 'ENTER_EPILOGUE':
      return {
        titleKey: 'coop.toasts.enteredEpilogue',
        tone: 'info',
        actorName,
      };
    default:
      return undefined;
  }
}

export const useGameStore = create<GameStoreState>((set, get) => ({
  worldState: createInitialWorldState('BOOT'),
  sessionMeta: createInitialSessionMeta(),

  activeOverlay: 'none',
  activeDocumentId: null,
  hoveredInteractable: null,
  flashlightOn: true,
  playerZone: 'exterior',
  currentSurface: 'wet_asphalt',
  pointerLocked: false,
  audioUnlocked: false,
  shaderCompiled: false,
  qualityTier: 'high',
  toastNotification: null,
  settings: { ...DEFAULT_SETTINGS },

  chatMessages: [],
  worldPings: [],
  chatInputOpen: false,

  dispatchGameEvent: (event, actorId, options) => {
    const { worldState, sessionMeta } = get();
    const { nextWorld, result } = reduceWorldState(worldState, event);
    const isRemote = Boolean(options?.fromRemote);
    const actorName = options?.actorName;

    let toastPayload = result.toast;
    if (isRemote) {
      if (toastPayload) {
        toastPayload = actorName
          ? { ...toastPayload, actorName }
          : toastPayload;
      } else if (result.accepted) {
        toastPayload = getRemoteFallbackToast(event, actorName);
      }
    }

    set((state) => {
      const toastNotification = toastPayload
        ? {
            ...toastPayload,
            id: ++toastCounter,
            createdAt: Date.now(),
          }
        : state.toastNotification;

      let activeOverlay = state.activeOverlay;
      let activeDocumentId = state.activeDocumentId;

      if (isRemote && result.accepted) {
        if (event.type === 'BEGIN_OPEN_PARCEL') {
          activeOverlay = 'inspect_parcel';
          activeDocumentId = 'C7';
        } else if (
          event.type === 'ENTER_EPILOGUE' ||
          event.type === 'CHOOSE_EPILOGUE'
        ) {
          activeOverlay = 'epilogue';
          activeDocumentId = null;
        }
      }

      return {
        worldState: nextWorld,
        toastNotification,
        activeOverlay,
        activeDocumentId,
      };
    });

    if (
      !isRemote &&
      sessionMeta.mode === 'coop' &&
      registeredCoopEventSender &&
      nextWorld !== worldState
    ) {
      const resolvedActorId = actorId ?? sessionMeta.localPlayerId;
      const resolvedActorName =
        sessionMeta.players[resolvedActorId]?.name ??
        sessionMeta.localPlayerName;
      registeredCoopEventSender(
        event,
        nextWorld,
        resolvedActorId,
        resolvedActorName,
      );
    }

    return result;
  },

  setShaderCompiled: (compiled) => {
    set((state) => {
      const nextAct =
        compiled && state.worldState.act === 'BOOT'
          ? 'TITLE'
          : state.worldState.act;
      return {
        shaderCompiled: compiled,
        worldState:
          nextAct !== state.worldState.act
            ? { ...state.worldState, act: nextAct }
            : state.worldState,
      };
    });
  },

  enterSquare: () => {
    set({ audioUnlocked: true, activeOverlay: 'none', activeDocumentId: null });
    get().dispatchGameEvent({ type: 'ENTER_SQUARE' });
  },

  discoverClue: (clueId) =>
    get().dispatchGameEvent({ type: 'DISCOVER_CLUE', clueId }),

  inspectExtra: (extraId) =>
    get().dispatchGameEvent({ type: 'INSPECT_EXTRA', extraId }),

  peelParcelTape: () =>
    get().dispatchGameEvent({ type: 'PEEL_PARCEL_TAPE' }),

  setRadioFrequency: (frequency) => {
    get().dispatchGameEvent({ type: 'SET_RADIO_FREQUENCY', frequency });
  },

  recordRadioStation: (station) =>
    get().dispatchGameEvent({ type: 'TUNE_RADIO_STATION', station }),

  openBuildingGate: () => {
    get().dispatchGameEvent({ type: 'OPEN_BUILDING_GATE' });
  },

  enterApartment: () => {
    get().dispatchGameEvent({ type: 'ENTER_APARTMENT' });
  },

  submitKeypadCode: (code) => {
    const res = get().dispatchGameEvent({ type: 'SUBMIT_KEYPAD_CODE', code });
    return Boolean(res.keypadUnlocked);
  },

  assignDeductionSlot: (deductionId, slotId, cardId) => {
    get().dispatchGameEvent({
      type: 'ASSIGN_DEDUCTION_SLOT',
      deductionId,
      slotId,
      cardId,
    });
  },

  verifyDeduction: (deductionId) => {
    const res = get().dispatchGameEvent({
      type: 'VERIFY_DEDUCTION',
      deductionId,
    });
    return (
      res.verification ?? {
        complete: false,
        solved: false,
        feedbackKey: 'deductions.incompleteHint',
      }
    );
  },

  openParcelOnDesk: () => {
    const res = get().dispatchGameEvent({
      type: 'BEGIN_OPEN_PARCEL',
      timestamp: Date.now(),
    });
    if (res.accepted) {
      set({ activeOverlay: 'inspect_parcel', activeDocumentId: 'C7' });
    }
    return res;
  },

  completeTwistSilence: () => {
    get().dispatchGameEvent({ type: 'COMPLETE_TWIST_SILENCE' });
  },

  enterEpilogue: () => {
    const res = get().dispatchGameEvent({ type: 'ENTER_EPILOGUE' });
    if (res.accepted) {
      set({ activeOverlay: 'epilogue', activeDocumentId: null });
    }
  },

  chooseEpilogue: (choice) => {
    get().dispatchGameEvent({ type: 'CHOOSE_EPILOGUE', choice });
    set({ activeOverlay: 'epilogue' });
  },

  setActiveOverlay: (overlay, documentId = null) => {
    set({
      activeOverlay: overlay,
      activeDocumentId: documentId,
    });
  },

  closeOverlay: () => {
    set({
      activeOverlay: 'none',
      activeDocumentId: null,
    });
  },

  setHoveredInteractable: (item) => {
    const prev = get().hoveredInteractable;
    if (prev?.id === item?.id && prev?.actionKey === item?.actionKey) {
      return;
    }
    set({ hoveredInteractable: item });
  },

  toggleFlashlight: (force) => {
    set((state) => {
      const nextOn = typeof force === 'boolean' ? force : !state.flashlightOn;
      if (nextOn === state.flashlightOn) return state;
      const localId = state.sessionMeta.localPlayerId;
      const localPlayer = state.sessionMeta.players[localId];
      return {
        flashlightOn: nextOn,
        sessionMeta: localPlayer
          ? {
              ...state.sessionMeta,
              players: {
                ...state.sessionMeta.players,
                [localId]: { ...localPlayer, flashlightOn: nextOn },
              },
            }
          : state.sessionMeta,
      };
    });
  },

  setPlayerZone: (zone) => {
    const prev = get().playerZone;
    if (prev === zone) return;
    set((state) => {
      const localId = state.sessionMeta.localPlayerId;
      const localPlayer = state.sessionMeta.players[localId];
      return {
        playerZone: zone,
        sessionMeta: localPlayer
          ? {
              ...state.sessionMeta,
              players: {
                ...state.sessionMeta.players,
                [localId]: { ...localPlayer, zone },
              },
            }
          : state.sessionMeta,
      };
    });
    if (zone === 'apartment' && !get().worldState.apartmentDoorEntered) {
      get().dispatchGameEvent({ type: 'ENTER_APARTMENT' });
    }
  },

  setCurrentSurface: (surface) => {
    if (get().currentSurface === surface) return;
    set({ currentSurface: surface });
  },

  setPointerLocked: (locked) => {
    if (get().pointerLocked === locked) return;
    set({ pointerLocked: locked });
  },

  setAudioUnlocked: (unlocked) => {
    if (get().audioUnlocked === unlocked) return;
    set({ audioUnlocked: unlocked });
  },

  setQualityTier: (tier) => {
    if (get().qualityTier === tier) return;
    set({ qualityTier: tier });
  },

  updateSettings: (partial) => {
    set((state) => {
      const nextSettings: GameSettings = {
        ...state.settings,
        ...partial,
        fov:
          partial.fov !== undefined
            ? Math.max(60, Math.min(90, partial.fov))
            : state.settings.fov,
        mouseSensitivity:
          partial.mouseSensitivity !== undefined
            ? Math.max(0.2, Math.min(3.0, partial.mouseSensitivity))
            : state.settings.mouseSensitivity,
        masterVolume:
          partial.masterVolume !== undefined
            ? Math.max(0, Math.min(1, partial.masterVolume))
            : state.settings.masterVolume,
      };
      if (partial.language && partial.language !== state.settings.language) {
        syncDocumentLanguage(partial.language);
      }
      return { settings: nextSettings };
    });
  },

  setLanguage: (lang) => {
    syncDocumentLanguage(lang);
    set((state) => ({
      settings: { ...state.settings, language: lang },
    }));
  },

  showToast: (toast) => {
    set({
      toastNotification: {
        ...toast,
        id: ++toastCounter,
        createdAt: Date.now(),
      },
    });
  },

  clearToast: () => set({ toastNotification: null }),

  resetGame: () => {
    get().dispatchGameEvent({ type: 'RESET_WORLD' });
    const { localPlayerId, localPlayerName } = get().sessionMeta;
    set({
      activeOverlay: 'none',
      activeDocumentId: null,
      hoveredInteractable: null,
      flashlightOn: true,
      playerZone: 'exterior',
      currentSurface: 'wet_asphalt',
      toastNotification: null,
      chatMessages: [],
      worldPings: [],
      chatInputOpen: false,
      sessionMeta: createInitialSessionMeta(localPlayerId, localPlayerName),
    });
  },

  applyWorldSnapshot: (snapshot) => {
    set({ worldState: snapshot });
  },

  upsertPlayerSnapshot: (snapshot) => {
    set((state) => ({
      sessionMeta: {
        ...state.sessionMeta,
        players: {
          ...state.sessionMeta.players,
          [snapshot.id]: snapshot,
        },
      },
    }));
  },

  removePlayerSnapshot: (playerId) => {
    set((state) => {
      if (playerId === state.sessionMeta.localPlayerId) return state;
      const { [playerId]: _removed, ...rest } = state.sessionMeta.players;
      return {
        sessionMeta: {
          ...state.sessionMeta,
          players: rest,
        },
      };
    });
  },

  setSessionMetaPartial: (partial) => {
    set((state) => ({
      sessionMeta: {
        ...state.sessionMeta,
        ...partial,
      },
    }));
  },

  setLocalPlayerName: (name) => {
    const safeName = name.trim().slice(0, 24) || 'Karim';
    set((state) => {
      const localId = state.sessionMeta.localPlayerId;
      const localPlayer = state.sessionMeta.players[localId];
      return {
        sessionMeta: {
          ...state.sessionMeta,
          localPlayerName: safeName,
          players: localPlayer
            ? {
                ...state.sessionMeta.players,
                [localId]: { ...localPlayer, name: safeName },
              }
            : state.sessionMeta.players,
        },
      };
    });
  },

  addChatMessage: (message) => {
    set((state) => {
      if (state.chatMessages.some((m) => m.id === message.id)) {
        return state;
      }
      const next = [...state.chatMessages, message];
      return {
        chatMessages:
          next.length > MAX_CHAT_MESSAGES
            ? next.slice(next.length - MAX_CHAT_MESSAGES)
            : next,
      };
    });
  },

  addWorldPing: (ping) => {
    const now = Date.now();
    set((state) => {
      if (state.worldPings.some((p) => p.id === ping.id)) {
        return state;
      }
      const active = state.worldPings.filter((p) => p.expiresAt > now);
      const next = [...active, ping];
      return {
        worldPings:
          next.length > MAX_WORLD_PINGS
            ? next.slice(next.length - MAX_WORLD_PINGS)
            : next,
      };
    });
  },

  pruneExpiredPings: (now = Date.now()) => {
    set((state) => {
      const hasExpired = state.worldPings.some((p) => p.expiresAt <= now);
      if (!hasExpired) return state;
      return {
        worldPings: state.worldPings.filter((p) => p.expiresAt > now),
      };
    });
  },

  setChatInputOpen: (open) => {
    if (get().chatInputOpen === open) return;
    set({ chatInputOpen: open });
  },

  applyRemoteWorldEvent: (event, actorId, actorName, snapshot) => {
    const before = get().worldState;
    const res = get().dispatchGameEvent(event, actorId, {
      fromRemote: true,
      actorName,
    });

    if (snapshot) {
      const current = get().worldState;
      if (
        snapshot.eventSeq > current.eventSeq ||
        (!res.accepted && snapshot.eventSeq >= current.eventSeq)
      ) {
        set((state) => {
          let activeOverlay = state.activeOverlay;
          let activeDocumentId = state.activeDocumentId;
          if (snapshot.parcelOpened && !before.parcelOpened) {
            activeOverlay = 'inspect_parcel';
            activeDocumentId = 'C7';
          } else if (
            snapshot.act === 'EPILOGUE' &&
            before.act !== 'EPILOGUE'
          ) {
            activeOverlay = 'epilogue';
            activeDocumentId = null;
          }
          return {
            worldState: snapshot,
            activeOverlay,
            activeDocumentId,
          };
        });
      }
    }

    return res;
  },

  resetSessionToSolo: () => {
    const { localPlayerId, localPlayerName } = get().sessionMeta;
    set({
      sessionMeta: createInitialSessionMeta(localPlayerId, localPlayerName),
      chatMessages: [],
      worldPings: [],
      chatInputOpen: false,
    });
  },

  updateLocalPlayerPose: (position, yaw, pitch, flashlightDir) => {
    set((state) => {
      const localId = state.sessionMeta.localPlayerId;
      const localPlayer = state.sessionMeta.players[localId];
      if (!localPlayer) return state;
      return {
        sessionMeta: {
          ...state.sessionMeta,
          players: {
            ...state.sessionMeta.players,
            [localId]: {
              ...localPlayer,
              position,
              yaw,
              pitch,
              flashlightDir,
              lastUpdated: Date.now(),
            },
          },
        },
      };
    });
  },

  qaPrepareClimaxState: () => {
    const allClues: ClueId[] = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'];
    const allCardIds = DEDUCTIONS_DATA.cards.map((c) => c.id);
    const solvedDeductions = createInitialDeductions();
    for (const def of DEDUCTIONS_DATA.deductions) {
      const slots: Record<string, string | null> = {};
      for (const slot of def.slots) {
        slots[slot.id] = slot.correctCardId;
      }
      solvedDeductions[def.id] = {
        slots,
        solved: true,
        attempts: 1,
        lastFeedbackKey: def.solvedNoteKey,
      };
    }

    const base = createInitialWorldState('ACT_3');
    const qaWorld = finalizeWorld({
      ...base,
      act: 'ACT_3',
      discoveredClues: allClues,
      inspectedExtras: ['tea_cup', 'moving_boxes', 'eviction_notice', 'karim_box'],
      reframedClues: ['C1'],
      unlockedCardIds: allCardIds,
      parcelTapePeeled: true,
      parcelOpened: false,
      radioFrequency: 94.7,
      radioTunedStations: ['94.7', '103.3'],
      buildingGateOpened: true,
      apartmentDoorEntered: true,
      studyDoorUnlocked: true,
      deductions: solvedDeductions,
    });

    set({
      worldState: qaWorld,
      activeOverlay: 'none',
      activeDocumentId: null,
      playerZone: 'study',
    });
  },
}));
