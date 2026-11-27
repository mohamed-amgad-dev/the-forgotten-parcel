export type Language = 'ar' | 'en';

export type GameAct =
  | 'BOOT'
  | 'TITLE'
  | 'ACT_1'
  | 'ACT_2'
  | 'ACT_3'
  | 'TWIST'
  | 'EPILOGUE';

export type PlayerZone = 'exterior' | 'hallway' | 'apartment' | 'study';

export type SurfaceType =
  | 'wet_asphalt'
  | 'puddle'
  | 'stone_hall'
  | 'wood_stairs'
  | 'apartment_floor';

export type OverlayType =
  | 'none'
  | 'inspect_parcel'
  | 'inspect_doc'
  | 'deduction'
  | 'radio'
  | 'keypad'
  | 'pause'
  | 'epilogue';

export type QualityTier = 'high' | 'medium' | 'low';

export type EpilogueChoice = 'take_watch' | 'leave_watch' | null;

export type ClueId = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';

export type ExtraInspectableId =
  | 'tea_cup'
  | 'moving_boxes'
  | 'eviction_notice'
  | 'karim_box';

export type InspectableId =
  | ClueId
  | ExtraInspectableId
  | 'parcel'
  | 'radio'
  | 'study_keypad'
  | 'building_door'
  | 'apartment_door'
  | 'study_window';

export type ClueCategory = 'time' | 'place' | 'code' | 'identity';

export type WorldNodeId = 'N1' | 'N2' | 'N3' | 'N4' | 'N5';

export type RadioStationFreq = '94.7' | '103.3';

export type CodeDiscoveryPath = 'dates_c1_c3_c4' | 'dtmf_947' | 'tape_1033';

export type DeductionId = 'D1' | 'D2' | 'D3';

export type SessionMode = 'solo' | 'coop';

export type CoopConnectionStatus =
  | 'idle'
  | 'creating'
  | 'joining'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type CoopTransportMode =
  | 'none'
  | 'peerjs'
  | 'cloud_relay'
  | 'local_bridge'
  | 'hybrid';

export type CoopSignalType =
  | 'come_here'
  | 'found_something'
  | 'check_board'
  | 'listen_radio';

export type QaViewpointId =
  | 'plaza_scooter'
  | 'cafe_facade'
  | 'building14_window'
  | 'apartment_radio'
  | 'study_desk';

export interface HoveredInteractable {
  id: string;
  inspectableId: InspectableId;
  clueId?: ClueId;
  extraId?: ExtraInspectableId;
  labelKey: string;
  actionKey: string;
  keyHint: string;
  distance: number;
}

export interface GameSettings {
  fov: number;
  mouseSensitivity: number;
  headBobEnabled: boolean;
  masterVolume: number;
  language: Language;
}

export interface ToastNotification {
  id: number;
  titleKey: string;
  bodyKey?: string;
  tone: 'info' | 'clue' | 'warning' | 'reframe';
  createdAt: number;
  actorName?: string;
}

/**
 * Multiplayer-ready player snapshot (Phase 1 maintains the local player;
 * Phase 2 co-op adds up to 3 remote player snapshots synced over transport).
 */
export interface PlayerSnapshot {
  id: string;
  name: string;
  zone: PlayerZone;
  position: [number, number, number];
  yaw: number;
  pitch: number;
  flashlightOn: boolean;
  flashlightDir: [number, number, number];
  color: string;
  isHost: boolean;
  isLocal: boolean;
  isSpeaking?: boolean;
  lastUpdated?: number;
}

export interface SessionMeta {
  mode: SessionMode;
  roomCode: string | null;
  localPlayerId: string;
  localPlayerName: string;
  isHost: boolean;
  maxPlayers: number;
  connectionStatus: CoopConnectionStatus;
  transportMode: CoopTransportMode;
  errorMessage: string | null;
  voiceEnabled: boolean;
  micMuted: boolean;
  players: Record<string, PlayerSnapshot>;
}

export interface CoopChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  text?: string;
  signalType?: CoopSignalType;
  timestamp: number;
  isSystem?: boolean;
}

export interface CoopWorldPing {
  id: string;
  senderId: string;
  senderName: string;
  color: string;
  position: [number, number, number];
  signalType: CoopSignalType;
  createdAt: number;
  expiresAt: number;
}

export interface CoopPlayerProfile {
  id: string;
  name: string;
  zone: PlayerZone;
  position: [number, number, number];
  yaw: number;
  pitch: number;
  flashlightOn: boolean;
  flashlightDir: [number, number, number];
}

export interface DispatchGameEventOptions {
  fromRemote?: boolean;
  actorName?: string;
}

export type CoopPacket =
  | {
      type: 'hello';
      profile: CoopPlayerProfile;
    }
  | {
      type: 'welcome';
      roomCode: string;
      assignedColor: string;
      worldState: SerializableWorldState;
      players: Record<string, PlayerSnapshot>;
      chatHistory: CoopChatMessage[];
    }
  | {
      type: 'player_joined';
      player: PlayerSnapshot;
    }
  | {
      type: 'player_left';
      playerId: string;
      reason?: string;
    }
  | {
      type: 'pose';
      playerId: string;
      position: [number, number, number];
      yaw: number;
      pitch: number;
      zone: PlayerZone;
      flashlightOn: boolean;
      flashlightDir: [number, number, number];
      isSpeaking?: boolean;
      timestamp?: number;
    }
  | {
      type: 'world_event';
      msgId: string;
      event: GameEvent;
      actorId: string;
      actorName: string;
      eventSeq: number;
      snapshot?: SerializableWorldState;
    }
  | {
      type: 'world_snapshot';
      worldState: SerializableWorldState;
      reason: string;
    }
  | {
      type: 'chat';
      msgId: string;
      message: CoopChatMessage;
    }
  | {
      type: 'ping';
      msgId: string;
      ping: CoopWorldPing;
    }
  | {
      type: 'room_full';
      maxPlayers: number;
    }
  | {
      type: 'host_closed';
      reason?: string;
    };

export interface DeductionProgress {
  slots: Record<string, string | null>;
  solved: boolean;
  attempts: number;
  lastFeedbackKey: string | null;
}

export interface DeductionVerificationResult {
  complete: boolean;
  solved: boolean;
  feedbackKey: string;
}

/**
 * Pure JSON-serializable shared world state.
 * Designed so Phase 2 co-op can replicate snapshots or replay GameEvents
 * without rewriting any Phase 1 single-player logic.
 */
export interface SerializableWorldState {
  act: GameAct;
  tensionLevel: number;
  discoveredClues: ClueId[];
  inspectedExtras: ExtraInspectableId[];
  reframedClues: ClueId[];
  unlockedCardIds: string[];
  parcelTapePeeled: boolean;
  parcelOpened: boolean;
  radioFrequency: number;
  radioTunedStations: RadioStationFreq[];
  codeDiscoveryPaths: CodeDiscoveryPath[];
  buildingGateOpened: boolean;
  apartmentDoorEntered: boolean;
  studyDoorUnlocked: boolean;
  deductions: Record<DeductionId, DeductionProgress>;
  twistSilenceStartedAt: number | null;
  twistSilenceComplete: boolean;
  epilogueChoice: EpilogueChoice;
  eventSeq: number;
}

/**
 * Deterministic event union for world mutations.
 * All shared narrative/puzzle state transitions go through dispatchGameEvent.
 */
export type GameEvent =
  | { type: 'ENTER_SQUARE' }
  | { type: 'DISCOVER_CLUE'; clueId: ClueId }
  | { type: 'INSPECT_EXTRA'; extraId: ExtraInspectableId }
  | { type: 'PEEL_PARCEL_TAPE' }
  | { type: 'SET_RADIO_FREQUENCY'; frequency: number }
  | { type: 'TUNE_RADIO_STATION'; station: RadioStationFreq }
  | { type: 'OPEN_BUILDING_GATE' }
  | { type: 'ENTER_APARTMENT' }
  | { type: 'SUBMIT_KEYPAD_CODE'; code: string }
  | {
      type: 'ASSIGN_DEDUCTION_SLOT';
      deductionId: DeductionId;
      slotId: string;
      cardId: string | null;
    }
  | { type: 'VERIFY_DEDUCTION'; deductionId: DeductionId }
  | { type: 'BEGIN_OPEN_PARCEL'; timestamp: number }
  | { type: 'COMPLETE_TWIST_SILENCE' }
  | { type: 'ENTER_EPILOGUE' }
  | { type: 'CHOOSE_EPILOGUE'; choice: Exclude<EpilogueChoice, null> }
  | { type: 'RESET_WORLD' };

export interface DispatchResult {
  accepted: boolean;
  eventSeq: number;
  verification?: DeductionVerificationResult;
  keypadUnlocked?: boolean;
  toast?: Omit<ToastNotification, 'id' | 'createdAt'>;
}

/* -------------------------------------------------------------------------- */
/* Data Schema Types (src/data/clues.json & src/data/deductions.json)         */
/* -------------------------------------------------------------------------- */

export interface InspectionHotspot {
  id: string;
  labelKey: string;
  detailKey: string;
  triggersAction?: 'peel_parcel_tape';
  requiresTapePeeled?: boolean;
}

export interface ClueDefinition {
  id: ClueId;
  node: WorldNodeId;
  zone: PlayerZone;
  category: ClueCategory;
  titleKey: string;
  locationKey: string;
  objectType: 'parcel' | 'paper' | 'radio' | 'keypad' | 'box' | 'document';
  surfaceSummaryKey: string;
  surfaceDocumentKey: string;
  secondaryDocumentKey?: string;
  reframeSummaryKey: string;
  reframeNoteKey: string;
  unlocksCardIds: string[];
  reframeUnlocksCardIds?: string[];
  informsDeductions: DeductionId[];
  inspectionHotspots?: InspectionHotspot[];
  codePaths?: CodeDiscoveryPath[];
}

export interface ExtraInspectableDefinition {
  id: ExtraInspectableId;
  node: WorldNodeId;
  zone: PlayerZone;
  titleKey: string;
  bodyKey: string;
  relatedClueId?: ClueId;
  unlocksCardIds?: string[];
}

export interface CodePathDefinition {
  id: CodeDiscoveryPath;
  code: '1411';
  requiredClues: ClueId[];
  requiredStations?: RadioStationFreq[];
  titleKey: string;
  explanationKey: string;
}

export interface CluesDataFile {
  roomCode: '1411';
  clues: ClueDefinition[];
  extras: ExtraInspectableDefinition[];
  codePaths: CodePathDefinition[];
}

export interface DeductionCardDefinition {
  id: string;
  category: ClueCategory;
  labelKey: string;
  detailKey: string;
  starter?: boolean;
}

export interface DeductionSlotDefinition {
  id: string;
  labelKey: string;
  acceptedCategory: ClueCategory;
  correctCardId: string;
}

export interface DeductionMismatchRule {
  /** Triggers if this slot holds this wrong card */
  slotId?: string;
  cardId: string;
  feedbackKey: string;
}

export interface DeductionDefinition {
  id: DeductionId;
  order: number;
  actTarget: GameAct;
  questionKey: string;
  contextKey: string;
  slots: DeductionSlotDefinition[];
  solvedNoteKey: string;
  defaultMismatchKey: string;
  mismatchRules: DeductionMismatchRule[];
}

export interface CategoryStyleMeta {
  color: string;
  labelKey: string;
}

export interface DeductionsDataFile {
  categories: Record<ClueCategory, CategoryStyleMeta>;
  cards: DeductionCardDefinition[];
  deductions: DeductionDefinition[];
}
