import Peer, { type DataConnection } from 'peerjs';
import {
  COOP_MAX_PLAYERS,
  COOP_PLAYER_COLORS,
  registerCoopEventSender,
  t,
  useGameStore,
} from '../store/useGameStore';
import type {
  CoopChatMessage,
  CoopPacket,
  CoopPlayerProfile,
  CoopSignalType,
  CoopTransportMode,
  CoopWorldPing,
  GameEvent,
  PlayerSnapshot,
  PlayerZone,
  SerializableWorldState,
} from '../types/game';
import { HttpRelayTransport } from './HttpRelayTransport';
import { VoiceChatManager } from './VoiceChatManager';

export interface CoopPosePayload {
  position: [number, number, number];
  yaw: number;
  pitch: number;
  zone: PlayerZone;
  flashlightOn: boolean;
  flashlightDir: [number, number, number];
}

export interface CoopManagerAPI {
  init(): void;
  createRoom(playerName?: string): Promise<string>;
  joinRoom(roomCode: string, playerName?: string): Promise<void>;
  leaveRoom(): void;
  getInviteUrl(roomCode?: string): string;
  parseRoomCodeFromUrl(): string | null;
  sendPose(pose: CoopPosePayload): void;
  sendChat(text: string): boolean;
  sendSignal(
    signalType: CoopSignalType,
    position: [number, number, number],
  ): boolean;
  broadcastWorldSnapshot(reason?: string): void;
  toggleVoice(): Promise<boolean>;
  toggleMicMute(): boolean;
  getRemotePoseBuffer(): ReadonlyMap<string, PlayerSnapshot>;
  onPingReceived(cb: (ping: CoopWorldPing) => void): () => void;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* Constants & Internal Helpers                                               */
/* -------------------------------------------------------------------------- */

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 5;
const PEER_PREFIX = 'fp-v1-';
const BRIDGE_PREFIX = 'fp-room-';

const HOST_READY_TIMEOUT_MS = 9000;
const JOIN_TIMEOUT_MS = 18000;
const JOIN_RETRY_DELAY_MS = 2500;
const MAX_JOIN_RETRIES = 3;
const LOBBY_HEARTBEAT_MS = 5000;
const RELAY_STALE_TIMEOUT_MS = 32000;
const POSE_INTERVAL_MS = 66; // ~15 Hz
const POSE_HEARTBEAT_MS = 1500;
const CHAT_COOLDOWN_MS = 800;
const SIGNAL_COOLDOWN_MS = 2500;
const PING_LIFETIME_MS = 6500;
const SEEN_ID_LIMIT = 256;
const MAX_CHAT_LENGTH = 140;

const PEER_CONFIG = {
  pingInterval: 5000,
  config: {
    iceCandidatePoolSize: 4,
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ],
  },
};

const CRITICAL_EVENTS = new Set<GameEvent['type']>([
  'SUBMIT_KEYPAD_CODE',
  'VERIFY_DEDUCTION',
  'BEGIN_OPEN_PARCEL',
  'ENTER_EPILOGUE',
  'CHOOSE_EPILOGUE',
  'RESET_WORLD',
]);

interface LocalBridgeEnvelope {
  __fpBridge: 1;
  fromId: string;
  toId?: string;
  packet: CoopPacket;
}

class BoundedSeenSet {
  private readonly maxSize: number;
  private readonly set = new Set<string>();

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  public has(id: string): boolean {
    return this.set.has(id);
  }

  public add(id: string): void {
    if (this.set.has(id)) {
      this.set.delete(id);
    }
    this.set.add(id);
    if (this.set.size > this.maxSize) {
      const oldest = this.set.values().next().value;
      if (oldest !== undefined) {
        this.set.delete(oldest);
      }
    }
  }

  public clear(): void {
    this.set.clear();
  }
}

function generateRandomId(prefix: string): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}`;
}

function generateRoomCode(): string {
  let code = '';
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  ) {
    const bytes = new Uint8Array(ROOM_CODE_LENGTH);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    return code;
  }
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code +=
      ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{4,8}$/.test(code);
}

function cloneSnapshot(snap: PlayerSnapshot): PlayerSnapshot {
  return {
    ...snap,
    position: [snap.position[0], snap.position[1], snap.position[2]],
    flashlightDir: [
      snap.flashlightDir[0],
      snap.flashlightDir[1],
      snap.flashlightDir[2],
    ],
  };
}

function isLocalBridgeEnvelope(data: unknown): data is LocalBridgeEnvelope {
  return (
    Boolean(data) &&
    typeof data === 'object' &&
    (data as LocalBridgeEnvelope).__fpBridge === 1 &&
    typeof (data as LocalBridgeEnvelope).fromId === 'string' &&
    Boolean((data as LocalBridgeEnvelope).packet)
  );
}

function isCoopPacket(data: unknown): data is CoopPacket {
  return (
    Boolean(data) &&
    typeof data === 'object' &&
    typeof (data as { type?: unknown }).type === 'string'
  );
}

/* -------------------------------------------------------------------------- */
/* CoopManager Implementation                                                 */
/* -------------------------------------------------------------------------- */

class CoopManager implements CoopManagerAPI {
  private initialized = false;
  private unregisterEventSender: (() => void) | null = null;
  private beforeUnloadHandler: (() => void) | null = null;

  private readonly tabPlayerId: string = generateRandomId('p');
  private msgCounter = 0;
  private sessionNonce = 0;

  private peer: Peer | null = null;
  private peerOpen = false;
  private bridge: BroadcastChannel | null = null;
  private relay: HttpRelayTransport | null = null;

  /** Host-side maps */
  private peerConnByPlayerId = new Map<string, DataConnection>();
  private playerIdByPeerConn = new Map<DataConnection, string>();
  private bridgePlayerIds = new Set<string>();
  private relayPlayerIds = new Set<string>();
  private relayLastSeen = new Map<string, number>();

  /** Guest-side host references */
  private hostConn: DataConnection | null = null;
  private hostPlayerId: string | null = null;
  private pendingJoinResolve: (() => void) | null = null;
  private pendingJoinTimer: ReturnType<typeof setTimeout> | null = null;
  private joinHelloTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  /** Hot-loop pose buffer (mutated in-place; zero Zustand writes on movement) */
  private readonly remotePoseBuffer = new Map<string, PlayerSnapshot>();
  private lastLocalPose: CoopPosePayload = {
    position: [0, 1.65, 9],
    yaw: 0,
    pitch: 0,
    zone: 'exterior',
    flashlightOn: true,
    flashlightDir: [0, 0, -1],
  };
  private lastSentPose: (CoopPosePayload & { isSpeaking: boolean }) | null =
    null;
  private lastPoseSentAt = 0;

  /** Cooldowns & deduplication */
  private readonly seenMsgIds = new BoundedSeenSet(SEEN_ID_LIMIT);
  private lastChatAt = 0;
  private lastSignalAt = 0;

  /** Ephemeral ping listeners */
  private readonly pingListeners = new Set<(ping: CoopWorldPing) => void>();

  /** Opt-in voice manager */
  private readonly voiceManager: VoiceChatManager;

  constructor() {
    this.voiceManager = new VoiceChatManager((speaking) => {
      this.handleLocalSpeakingChange(speaking);
    });
  }

  public init(): void {
    if (this.initialized) return;
    this.initialized = true;

    this.unregisterEventSender = registerCoopEventSender(
      (event, nextWorld, actorId, actorName) => {
        this.handleLocalWorldEvent(event, nextWorld, actorId, actorName);
      },
    );

    if (typeof window !== 'undefined') {
      this.beforeUnloadHandler = () => {
        this.sendLeaveSignalOnly();
        this.teardownTransports();
      };
      window.addEventListener('beforeunload', this.beforeUnloadHandler);
    }
  }

  public async createRoom(playerName?: string): Promise<string> {
    this.init();
    this.teardownRoomInternal(false);

    const nonce = ++this.sessionNonce;
    const cleanCode = generateRoomCode();
    const resolvedName = this.prepareLocalPlayer(playerName, true);
    const store = useGameStore.getState();

    this.openBridge(cleanCode);
    const hasBridge = this.bridge !== null;

    store.setSessionMetaPartial({
      mode: 'coop',
      roomCode: cleanCode,
      isHost: true,
      maxPlayers: COOP_MAX_PLAYERS,
      connectionStatus: 'creating',
      transportMode: hasBridge ? 'local_bridge' : 'none',
      errorMessage: null,
      voiceEnabled: false,
      micMuted: false,
    });

    // Ensure local player snapshot reflects host status and latest pose
    const localSnap = this.buildLocalPlayerSnapshot(
      resolvedName,
      COOP_PLAYER_COLORS[0],
      true,
    );
    store.setSessionMetaPartial({
      players: { [localSnap.id]: localSnap },
    });

    const hostPeerId = `${PEER_PREFIX}${cleanCode}`;

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.sessionNonce !== nonce) {
          resolve();
          return;
        }
        useGameStore.getState().setSessionMetaPartial({
          connectionStatus: 'connected',
          transportMode: this.computeTransportMode(),
          errorMessage: null,
        });
        this.startCoopHeartbeat(nonce);
        resolve();
      };

      const timer = setTimeout(finish, HOST_READY_TIMEOUT_MS);

      this.openRelay(cleanCode, nonce, 'create', undefined, () => {
        if (this.sessionNonce !== nonce) return;
        useGameStore.getState().setSessionMetaPartial({
          transportMode: this.computeTransportMode(),
        });
        finish();
      });

      try {
        const peer = new Peer(hostPeerId, PEER_CONFIG);
        this.peer = peer;

        peer.on('open', () => {
          if (this.sessionNonce !== nonce || this.peer !== peer) return;
          this.peerOpen = true;
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          finish();
        });

        peer.on('connection', (conn) => {
          if (this.sessionNonce !== nonce || this.peer !== peer) return;
          this.attachHostDataConnection(conn, nonce);
        });

        peer.on('call', (call) => {
          if (this.sessionNonce !== nonce || this.peer !== peer) return;
          this.voiceManager.handleIncomingCall(call);
        });

        peer.on('error', () => {
          if (this.sessionNonce !== nonce || this.peer !== peer) return;
          // Non-fatal: Cloud MQTT relay & BroadcastChannel remain active
          this.peerOpen = false;
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          if (this.relay?.isConnected()) {
            finish();
          }
        });

        peer.on('disconnected', () => {
          if (this.sessionNonce !== nonce || this.peer !== peer) return;
          this.peerOpen = false;
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          setTimeout(() => {
            if (
              this.sessionNonce === nonce &&
              this.peer === peer &&
              !peer.destroyed &&
              peer.disconnected
            ) {
              try {
                peer.reconnect();
              } catch {
                // Ignore reconnect errors during teardown
              }
            }
          }, 1200);
        });
      } catch {
        this.peerOpen = false;
        if (this.relay?.isConnected()) {
          finish();
        }
      }
    });

    return cleanCode;
  }

  public async joinRoom(roomCode: string, playerName?: string): Promise<void> {
    this.init();
    this.teardownRoomInternal(false);

    const nonce = ++this.sessionNonce;
    const cleanCode = normalizeRoomCode(roomCode);
    const store = useGameStore.getState();

    if (!isValidRoomCode(cleanCode)) {
      store.setSessionMetaPartial({
        connectionStatus: 'error',
        errorMessage: t('coop.status.error'),
      });
      return;
    }

    const resolvedName = this.prepareLocalPlayer(playerName, false);
    this.openBridge(cleanCode);

    const localSnap = this.buildLocalPlayerSnapshot(
      resolvedName,
      COOP_PLAYER_COLORS[1],
      false,
    );

    store.setSessionMetaPartial({
      mode: 'coop',
      roomCode: cleanCode,
      isHost: false,
      maxPlayers: COOP_MAX_PLAYERS,
      connectionStatus: 'joining',
      transportMode: this.bridge ? 'local_bridge' : 'none',
      errorMessage: null,
      voiceEnabled: false,
      micMuted: false,
      players: { [localSnap.id]: localSnap },
    });

    const helloPacket: CoopPacket = {
      type: 'hello',
      profile: this.buildLocalProfile(resolvedName),
    };

    // Immediately attempt same-origin local bridge handshake
    this.sendOverBridge(helloPacket);

    // Simultaneously connect via Vercel HTTPS relay (port 443 — 100% CGNAT/mobile-proof)
    const sendRelayHello = () => {
      if (
        this.sessionNonce !== nonce ||
        useGameStore.getState().sessionMeta.connectionStatus === 'connected'
      ) {
        return;
      }
      if (!this.relay?.isConnected()) return;
      this.sendOverRelay(
        {
          type: 'hello',
          profile: this.buildLocalProfile(
            useGameStore.getState().sessionMeta.localPlayerName,
          ),
        },
        '__host__',
      );
    };

    this.openRelay(cleanCode, nonce, 'join', helloPacket);

    this.joinHelloTimer = setInterval(() => {
      sendRelayHello();
    }, JOIN_RETRY_DELAY_MS);

    // Simultaneously attempt PeerJS WebRTC P2P connection to Host
    const hostPeerId = `${PEER_PREFIX}${cleanCode}`;
    try {
      const peer = new Peer(PEER_CONFIG);
      this.peer = peer;
      let retryCount = 0;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;

      const scheduleRetry = () => {
        if (
          this.sessionNonce !== nonce ||
          this.peer !== peer ||
          peer.destroyed ||
          useGameStore.getState().sessionMeta.connectionStatus === 'connected'
        ) {
          return;
        }
        if (retryCount >= MAX_JOIN_RETRIES || retryTimer !== null) return;
        retryCount += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (
            this.sessionNonce !== nonce ||
            this.peer !== peer ||
            peer.destroyed ||
            useGameStore.getState().sessionMeta.connectionStatus === 'connected'
          ) {
            return;
          }
          if (peer.disconnected) {
            try {
              peer.reconnect();
            } catch {
              // Ignore
            }
          }
          attemptConnect();
        }, JOIN_RETRY_DELAY_MS);
      };

      const attemptConnect = () => {
        if (
          this.sessionNonce !== nonce ||
          this.peer !== peer ||
          peer.destroyed ||
          useGameStore.getState().sessionMeta.connectionStatus === 'connected'
        ) {
          return;
        }
        const conn = peer.connect(hostPeerId, { reliable: true });
        this.hostConn = conn;

        conn.on('open', () => {
          if (this.sessionNonce !== nonce || this.hostConn !== conn) return;
          if (retryTimer !== null) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          this.safePeerSend(conn, {
            type: 'hello',
            profile: this.buildLocalProfile(
              useGameStore.getState().sessionMeta.localPlayerName,
            ),
          });
          if (this.voiceManager.isEnabled() && this.peer && conn.peer) {
            this.voiceManager.callPeer(this.peer, conn.peer);
          }
        });

        conn.on('data', (raw) => {
          if (this.sessionNonce !== nonce || this.hostConn !== conn) return;
          if (isCoopPacket(raw)) {
            this.handleIncomingPacket(raw, 'peerjs', undefined, conn);
          }
        });

        conn.on('close', () => {
          if (this.sessionNonce !== nonce || this.hostConn !== conn) return;
          this.hostConn = null;
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          scheduleRetry();
        });

        conn.on('error', () => {
          if (this.sessionNonce !== nonce || this.hostConn !== conn) return;
          this.hostConn = null;
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          scheduleRetry();
        });
      };

      peer.on('open', () => {
        if (this.sessionNonce !== nonce || this.peer !== peer) return;
        this.peerOpen = true;
        attemptConnect();
      });

      peer.on('call', (call) => {
        if (this.sessionNonce !== nonce || this.peer !== peer) return;
        this.voiceManager.handleIncomingCall(call);
      });

      peer.on('error', (err) => {
        if (this.sessionNonce !== nonce || this.peer !== peer) return;
        const errType = (err as { type?: string })?.type;
        if (errType === 'peer-unavailable' || errType === 'network') {
          scheduleRetry();
          return;
        }
        this.peerOpen = false;
        useGameStore.getState().setSessionMetaPartial({
          transportMode: this.computeTransportMode(),
        });
      });
    } catch {
      this.peerOpen = false;
    }

    await new Promise<void>((resolve) => {
      // If welcome already arrived synchronously before promise started
      if (
        this.sessionNonce !== nonce ||
        useGameStore.getState().sessionMeta.connectionStatus === 'connected'
      ) {
        resolve();
        return;
      }

      this.pendingJoinResolve = resolve;
      this.pendingJoinTimer = setTimeout(() => {
        if (this.sessionNonce !== nonce) {
          this.resolvePendingJoin();
          return;
        }
        const meta = useGameStore.getState().sessionMeta;
        if (meta.connectionStatus !== 'connected') {
          this.teardownTransports();
          useGameStore.getState().setSessionMetaPartial({
            mode: 'solo',
            roomCode: null,
            isHost: true,
            connectionStatus: 'error',
            transportMode: 'none',
            errorMessage: t('coop.status.error'),
          });
        }
        this.resolvePendingJoin();
      }, JOIN_TIMEOUT_MS);
    });
  }

  public leaveRoom(): void {
    this.sendLeaveSignalOnly();
    this.teardownRoomInternal(true);
  }

  public getInviteUrl(roomCode?: string): string {
    const code = normalizeRoomCode(
      roomCode ?? useGameStore.getState().sessionMeta.roomCode ?? '',
    );
    if (typeof window === 'undefined') {
      return code ? `?room=${code}` : '';
    }

    const currentParams = new URLSearchParams(window.location.search);
    const nextParams = new URLSearchParams();
    if (currentParams.get('qa') === '1') {
      nextParams.set('qa', '1');
    }
    if (code) {
      nextParams.set('room', code);
    }
    const query = nextParams.toString();
    return `${window.location.origin}${window.location.pathname}${query ? `?${query}` : ''}`;
  }

  public parseRoomCodeFromUrl(): string | null {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('room');
    if (!raw) return null;
    const normalized = normalizeRoomCode(raw);
    return isValidRoomCode(normalized) ? normalized : null;
  }

  public sendPose(pose: CoopPosePayload): void {
    this.lastLocalPose = {
      position: [pose.position[0], pose.position[1], pose.position[2]],
      yaw: pose.yaw,
      pitch: pose.pitch,
      zone: pose.zone,
      flashlightOn: pose.flashlightOn,
      flashlightDir: [
        pose.flashlightDir[0],
        pose.flashlightDir[1],
        pose.flashlightDir[2],
      ],
    };

    const meta = useGameStore.getState().sessionMeta;
    if (meta.mode !== 'coop' || meta.connectionStatus !== 'connected') {
      return;
    }

    const now = Date.now();
    if (now - this.lastPoseSentAt < POSE_INTERVAL_MS) {
      return;
    }

    const speaking = this.voiceManager.isSpeaking();
    const heartbeatDue = now - this.lastPoseSentAt >= POSE_HEARTBEAT_MS;

    if (!heartbeatDue && this.lastSentPose) {
      const prev = this.lastSentPose;
      const dx = pose.position[0] - prev.position[0];
      const dy = pose.position[1] - prev.position[1];
      const dz = pose.position[2] - prev.position[2];
      const movedSq = dx * dx + dy * dy + dz * dz;
      const dyaw = Math.abs(pose.yaw - prev.yaw);
      const dpitch = Math.abs(pose.pitch - prev.pitch);
      const dfx = Math.abs(pose.flashlightDir[0] - prev.flashlightDir[0]);
      const dfy = Math.abs(pose.flashlightDir[1] - prev.flashlightDir[1]);
      const dfz = Math.abs(pose.flashlightDir[2] - prev.flashlightDir[2]);

      const changed =
        movedSq > 0.000225 ||
        dyaw > 0.015 ||
        dpitch > 0.015 ||
        pose.zone !== prev.zone ||
        pose.flashlightOn !== prev.flashlightOn ||
        dfx > 0.02 ||
        dfy > 0.02 ||
        dfz > 0.02 ||
        speaking !== prev.isSpeaking;

      if (!changed) {
        return;
      }
    }

    this.lastPoseSentAt = now;
    this.lastSentPose = {
      ...this.lastLocalPose,
      isSpeaking: speaking,
    };

    const packet: CoopPacket = {
      type: 'pose',
      playerId: meta.localPlayerId,
      position: this.lastLocalPose.position,
      yaw: this.lastLocalPose.yaw,
      pitch: this.lastLocalPose.pitch,
      zone: this.lastLocalPose.zone,
      flashlightOn: this.lastLocalPose.flashlightOn,
      flashlightDir: this.lastLocalPose.flashlightDir,
      isSpeaking: speaking,
      timestamp: now,
    };

    this.sendOutgoingPacket(packet);
  }

  public sendChat(text: string): boolean {
    const cleaned = text.trim().slice(0, MAX_CHAT_LENGTH);
    if (!cleaned) return false;

    const now = Date.now();
    if (now - this.lastChatAt < CHAT_COOLDOWN_MS) {
      return false;
    }
    this.lastChatAt = now;

    const store = useGameStore.getState();
    const { localPlayerId, localPlayerName, players, mode, connectionStatus } =
      store.sessionMeta;
    const localColor = players[localPlayerId]?.color ?? COOP_PLAYER_COLORS[0];

    const id = this.nextMsgId('chat');
    const message: CoopChatMessage = {
      id,
      senderId: localPlayerId,
      senderName: localPlayerName,
      senderColor: localColor,
      text: cleaned,
      timestamp: now,
    };

    this.seenMsgIds.add(id);
    store.addChatMessage(message);

    if (mode === 'coop' && connectionStatus === 'connected') {
      this.sendOutgoingPacket({
        type: 'chat',
        msgId: id,
        message,
      });
    }

    return true;
  }

  public sendSignal(
    signalType: CoopSignalType,
    position: [number, number, number],
  ): boolean {
    const now = Date.now();
    if (now - this.lastSignalAt < SIGNAL_COOLDOWN_MS) {
      return false;
    }
    this.lastSignalAt = now;

    const store = useGameStore.getState();
    const { localPlayerId, localPlayerName, players, mode, connectionStatus } =
      store.sessionMeta;
    const localColor = players[localPlayerId]?.color ?? COOP_PLAYER_COLORS[0];

    const pingId = this.nextMsgId('ping');
    const chatId = this.nextMsgId('sig');

    const ping: CoopWorldPing = {
      id: pingId,
      senderId: localPlayerId,
      senderName: localPlayerName,
      color: localColor,
      position: [position[0], position[1], position[2]],
      signalType,
      createdAt: now,
      expiresAt: now + PING_LIFETIME_MS,
    };

    const message: CoopChatMessage = {
      id: chatId,
      senderId: localPlayerId,
      senderName: localPlayerName,
      senderColor: localColor,
      signalType,
      timestamp: now,
    };

    this.seenMsgIds.add(pingId);
    this.seenMsgIds.add(chatId);

    store.addWorldPing(ping);
    store.addChatMessage(message);
    this.emitPing(ping);

    if (mode === 'coop' && connectionStatus === 'connected') {
      this.sendOutgoingPacket({ type: 'ping', msgId: pingId, ping });
      this.sendOutgoingPacket({ type: 'chat', msgId: chatId, message });
    }

    return true;
  }

  public broadcastWorldSnapshot(reason = 'manual'): void {
    const store = useGameStore.getState();
    const { mode, connectionStatus } = store.sessionMeta;
    if (mode !== 'coop' || connectionStatus !== 'connected') {
      return;
    }
    const packet: CoopPacket = {
      type: 'world_snapshot',
      worldState: store.worldState,
      reason,
    };
    this.sendOutgoingPacket(packet);
  }

  public async toggleVoice(): Promise<boolean> {
    const store = useGameStore.getState();

    if (this.voiceManager.isEnabled()) {
      this.voiceManager.disable();
      store.setSessionMetaPartial({
        voiceEnabled: false,
        micMuted: false,
      });
      this.handleLocalSpeakingChange(false);
      return false;
    }

    const remotePeerIds = this.getConnectedPeerJsIds();
    const result = await this.voiceManager.enable(this.peer, remotePeerIds);

    if (result.ok) {
      useGameStore.getState().setSessionMetaPartial({
        voiceEnabled: true,
        micMuted: false,
      });
      return true;
    }

    useGameStore.getState().setSessionMetaPartial({
      voiceEnabled: false,
      micMuted: false,
    });
    useGameStore.getState().showToast({
      titleKey: 'coop.voice.unavailable',
      tone: 'warning',
    });
    return false;
  }

  public toggleMicMute(): boolean {
    if (!this.voiceManager.isEnabled()) {
      return false;
    }
    const muted = this.voiceManager.toggleMute();
    useGameStore.getState().setSessionMetaPartial({ micMuted: muted });
    return muted;
  }

  public getRemotePoseBuffer(): ReadonlyMap<string, PlayerSnapshot> {
    return this.remotePoseBuffer;
  }

  public onPingReceived(cb: (ping: CoopWorldPing) => void): () => void {
    this.pingListeners.add(cb);
    return () => {
      this.pingListeners.delete(cb);
    };
  }

  public dispose(): void {
    this.sendLeaveSignalOnly();
    this.teardownRoomInternal(false);
    this.voiceManager.dispose();
    this.pingListeners.clear();

    if (this.unregisterEventSender) {
      this.unregisterEventSender();
      this.unregisterEventSender = null;
    }

    if (this.beforeUnloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.beforeUnloadHandler);
      this.beforeUnloadHandler = null;
    }

    this.initialized = false;
  }

  /* ------------------------------------------------------------------------ */
  /* Local Event Hook & Outgoing Dispatch                                     */
  /* ------------------------------------------------------------------------ */

  private handleLocalWorldEvent(
    event: GameEvent,
    nextWorld: SerializableWorldState,
    actorId: string,
    actorName: string,
  ): void {
    const meta = useGameStore.getState().sessionMeta;
    if (meta.mode !== 'coop' || meta.connectionStatus !== 'connected') {
      return;
    }

    const msgId = this.nextMsgId('evt');
    this.seenMsgIds.add(msgId);

    const packet: CoopPacket = {
      type: 'world_event',
      msgId,
      event,
      actorId,
      actorName,
      eventSeq: nextWorld.eventSeq,
      snapshot:
        meta.isHost && CRITICAL_EVENTS.has(event.type) ? nextWorld : undefined,
    };

    this.sendOutgoingPacket(packet);
  }

  private sendOutgoingPacket(packet: CoopPacket): void {
    const meta = useGameStore.getState().sessionMeta;
    if (meta.isHost) {
      this.broadcastFromHost(packet);
    } else {
      this.sendToHost(packet);
    }
  }

  private broadcastFromHost(
    packet: CoopPacket,
    excludePlayerId?: string,
    options?: { skipBridge?: boolean; skipRelay?: boolean },
  ): void {
    if (!options?.skipBridge) {
      this.sendOverBridge(packet);
    }
    for (const [playerId, conn] of this.peerConnByPlayerId.entries()) {
      if (playerId === excludePlayerId) continue;
      this.safePeerSend(conn, packet);
    }
    if (
      !options?.skipRelay &&
      this.relay?.isConnected() &&
      (packet.type !== 'pose' || this.hasRelayOnlyPlayers())
    ) {
      this.sendOverRelay(packet, undefined, packet.type !== 'pose');
    }
  }

  private sendToHost(packet: CoopPacket): void {
    // Poses fan out directly to all same-origin tabs on the bridge (1 hop);
    // authoritative events/chat/pings target the Host so Host rebroadcasts authoritatively.
    const bridgeTarget =
      packet.type === 'pose' ? undefined : (this.hostPlayerId ?? undefined);
    this.sendOverBridge(packet, bridgeTarget);
    const peerReady = Boolean(this.hostConn && this.hostConn.open);
    if (peerReady && this.hostConn) {
      this.safePeerSend(this.hostConn, packet);
    }
    if (this.relay?.isConnected() && (!peerReady || packet.type !== 'pose')) {
      const relayTarget =
        packet.type === 'pose' ? undefined : (this.hostPlayerId ?? '__host__');
      this.sendOverRelay(packet, relayTarget, packet.type !== 'pose');
    }
  }

  private sendOverRelay(
    packet: CoopPacket,
    toId?: string,
    _allBrokers = false,
  ): void {
    if (!this.relay || !this.relay.isConnected()) return;
    this.relay.send(packet, toId);
  }

  private hasRelayOnlyPlayers(): boolean {
    for (const id of this.relayPlayerIds) {
      const conn = this.peerConnByPlayerId.get(id);
      if (!conn || !conn.open) {
        return true;
      }
    }
    return false;
  }

  private sendOverBridge(packet: CoopPacket, toId?: string): void {
    if (!this.bridge) return;
    const envelope: LocalBridgeEnvelope = {
      __fpBridge: 1,
      fromId: useGameStore.getState().sessionMeta.localPlayerId,
      toId,
      packet,
    };
    try {
      this.bridge.postMessage(envelope);
    } catch {
      // Ignore closed channel errors
    }
  }

  private safePeerSend(conn: DataConnection, packet: CoopPacket): void {
    if (!conn.open) return;
    try {
      conn.send(packet);
    } catch {
      // Ignore transient send failure
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Transport Setup & Incoming Packet Routing                                */
  /* ------------------------------------------------------------------------ */

  private openRelay(
    cleanCode: string,
    nonce: number,
    mode: 'create' | 'join',
    initialHello?: CoopPacket,
    onReady?: () => void,
  ): void {
    if (typeof fetch === 'undefined') {
      this.relay = null;
      return;
    }

    const transport = new HttpRelayTransport(cleanCode, this.tabPlayerId, {
      onStatusChange: () => {
        if (this.sessionNonce !== nonce || this.relay !== transport) return;
        useGameStore.getState().setSessionMetaPartial({
          transportMode: this.computeTransportMode(),
        });
      },
      onEnvelope: (env) => {
        if (this.sessionNonce !== nonce || this.relay !== transport) return;
        const meta = useGameStore.getState().sessionMeta;
        if (env.fromId === meta.localPlayerId) return;
        if (env.toId) {
          const isForMe =
            env.toId === meta.localPlayerId ||
            (env.toId === '__host__' && meta.isHost);
          if (!isForMe) return;
        }
        this.relayLastSeen.set(env.fromId, Date.now());
        if (env.packet.type === 'pose') {
          this.relayLastSeen.set(env.packet.playerId, Date.now());
        }
        this.handleIncomingPacket(env.packet, 'cloud_relay', env.fromId);
      },
      onFatalError: (reason) => {
        if (this.sessionNonce !== nonce || this.relay !== transport) return;
        if (reason === 'room_full') {
          this.teardownTransports();
          useGameStore.getState().setSessionMetaPartial({
            mode: 'solo',
            roomCode: null,
            isHost: true,
            connectionStatus: 'error',
            transportMode: 'none',
            errorMessage: t('coop.status.roomFull'),
          });
          this.resolvePendingJoin();
        }
      },
    });

    this.relay = transport;

    if (mode === 'create') {
      void transport.create().then((res) => {
        if (this.sessionNonce !== nonce || this.relay !== transport) return;
        if (res.ok) {
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          onReady?.();
        }
      });
    } else {
      void transport.join(initialHello).then((res) => {
        if (this.sessionNonce !== nonce || this.relay !== transport) return;
        if (res.ok) {
          useGameStore.getState().setSessionMetaPartial({
            transportMode: this.computeTransportMode(),
          });
          onReady?.();
        }
      });
    }
  }

  private startCoopHeartbeat(nonce: number): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    this.heartbeatTimer = setInterval(() => {
      if (this.sessionNonce !== nonce) return;
      const meta = useGameStore.getState().sessionMeta;
      if (meta.mode !== 'coop' || meta.connectionStatus !== 'connected') return;

      const now = Date.now();
      // Keep presence alive while waiting in the Title Lobby or Pause Menu
      if (now - this.lastPoseSentAt >= LOBBY_HEARTBEAT_MS) {
        this.lastPoseSentAt = now;
        this.sendOutgoingPacket({
          type: 'pose',
          playerId: meta.localPlayerId,
          position: this.lastLocalPose.position,
          yaw: this.lastLocalPose.yaw,
          pitch: this.lastLocalPose.pitch,
          zone: this.lastLocalPose.zone,
          flashlightOn: this.lastLocalPose.flashlightOn,
          flashlightDir: this.lastLocalPose.flashlightDir,
          isSpeaking: this.voiceManager.isSpeaking(),
          timestamp: now,
        });
      }

      // Host reaps stale cloud-relay players who closed their tab unexpectedly
      if (meta.isHost && this.relayPlayerIds.size > 0) {
        for (const playerId of Array.from(this.relayPlayerIds)) {
          if (this.bridgePlayerIds.has(playerId)) continue;
          const peerConn = this.peerConnByPlayerId.get(playerId);
          if (peerConn && peerConn.open) continue;
          const lastSeen = this.relayLastSeen.get(playerId) ?? 0;
          if (lastSeen > 0 && now - lastSeen > RELAY_STALE_TIMEOUT_MS) {
            this.handlePlayerLeft(playerId, 'timeout', true);
          }
        }
      }
    }, LOBBY_HEARTBEAT_MS);
  }

  private openBridge(cleanCode: string): void {
    if (typeof BroadcastChannel === 'undefined') {
      this.bridge = null;
      return;
    }
    try {
      const channel = new BroadcastChannel(`${BRIDGE_PREFIX}${cleanCode}`);
      const nonce = this.sessionNonce;
      channel.onmessage = (ev: MessageEvent) => {
        if (this.sessionNonce !== nonce || this.bridge !== channel) return;
        const data = ev.data;
        if (!isLocalBridgeEnvelope(data)) return;

        const localId = useGameStore.getState().sessionMeta.localPlayerId;
        if (data.fromId === localId) return;
        if (data.toId && data.toId !== localId) return;

        this.handleIncomingPacket(data.packet, 'local_bridge', data.fromId);
      };
      this.bridge = channel;
    } catch {
      this.bridge = null;
    }
  }

  private attachHostDataConnection(conn: DataConnection, nonce: number): void {
    conn.on('data', (raw) => {
      if (this.sessionNonce !== nonce) return;
      if (isCoopPacket(raw)) {
        const knownPlayerId = this.playerIdByPeerConn.get(conn);
        this.handleIncomingPacket(raw, 'peerjs', knownPlayerId, conn);
      }
    });

    const handleDisconnect = () => {
      if (this.sessionNonce !== nonce) return;
      const playerId = this.playerIdByPeerConn.get(conn);
      this.playerIdByPeerConn.delete(conn);
      if (playerId) {
        if (this.peerConnByPlayerId.get(playerId) === conn) {
          this.peerConnByPlayerId.delete(playerId);
        }
        this.voiceManager.removePeer(conn.peer);
        // Only treat as departed if not also connected over local bridge or cloud relay
        if (
          !this.bridgePlayerIds.has(playerId) &&
          !this.relayPlayerIds.has(playerId)
        ) {
          this.handlePlayerLeft(playerId, 'disconnected', true);
        }
      }
    };

    conn.on('close', handleDisconnect);
    conn.on('error', handleDisconnect);
  }

  private handleIncomingPacket(
    packet: CoopPacket,
    via: 'peerjs' | 'cloud_relay' | 'local_bridge',
    fromId?: string,
    conn?: DataConnection,
  ): void {
    const store = useGameStore.getState();
    const meta = store.sessionMeta;
    if (meta.mode !== 'coop') return;

    switch (packet.type) {
      case 'hello': {
        if (!meta.isHost) return;
        this.handleHostReceiveHello(packet.profile, via, conn);
        break;
      }

      case 'welcome': {
        if (meta.isHost) return;
        this.handleGuestReceiveWelcome(packet, fromId);
        break;
      }

      case 'room_full': {
        if (meta.isHost) return;
        this.teardownTransports();
        store.setSessionMetaPartial({
          mode: 'solo',
          roomCode: null,
          isHost: true,
          connectionStatus: 'error',
          transportMode: 'none',
          errorMessage: t('coop.status.roomFull'),
        });
        this.resolvePendingJoin();
        break;
      }

      case 'player_joined': {
        if (packet.player.id === meta.localPlayerId) return;
        const alreadyExists = Boolean(meta.players[packet.player.id]);
        const remoteSnap: PlayerSnapshot = {
          ...cloneSnapshot(packet.player),
          isLocal: false,
          lastUpdated: Date.now(),
        };
        store.upsertPlayerSnapshot(remoteSnap);
        this.remotePoseBuffer.set(remoteSnap.id, cloneSnapshot(remoteSnap));
        if (!alreadyExists) {
          store.showToast({
            titleKey: 'coop.toasts.joined',
            tone: 'info',
            actorName: remoteSnap.name,
          });
        }
        break;
      }

      case 'player_left': {
        if (packet.playerId === meta.localPlayerId) return;
        this.handlePlayerLeft(packet.playerId, packet.reason, meta.isHost);
        break;
      }

      case 'host_closed': {
        if (meta.isHost) return;
        this.teardownTransports();
        this.remotePoseBuffer.clear();
        this.seenMsgIds.clear();
        this.resolvePendingJoin();
        const reasonText = t('coop.status.hostLeft');
        store.resetSessionToSolo();
        store.setSessionMetaPartial({
          errorMessage: reasonText,
        });
        store.showToast({
          titleKey: 'coop.status.hostLeft',
          tone: 'warning',
        });
        break;
      }

      case 'pose': {
        if (packet.playerId === meta.localPlayerId) return;
        this.applyIncomingPose(packet);
        if (meta.isHost) {
          // Relay pose to other peers (skip bridge/relay if it already fanned out there)
          this.broadcastFromHost(packet, packet.playerId, {
            skipBridge: via === 'local_bridge',
            skipRelay: via === 'cloud_relay',
          });
        }
        break;
      }

      case 'world_event': {
        if (this.seenMsgIds.has(packet.msgId)) return;
        this.seenMsgIds.add(packet.msgId);

        if (meta.isHost) {
          const res = store.applyRemoteWorldEvent(
            packet.event,
            packet.actorId,
            packet.actorName,
          );
          const afterWorld = useGameStore.getState().worldState;
          const authoritativePacket: CoopPacket = {
            type: 'world_event',
            msgId: packet.msgId,
            event: packet.event,
            actorId: packet.actorId,
            actorName: packet.actorName,
            eventSeq: afterWorld.eventSeq,
            snapshot: CRITICAL_EVENTS.has(packet.event.type)
              ? afterWorld
              : undefined,
          };
          this.broadcastFromHost(authoritativePacket, packet.actorId);

          // If guest sequence diverged or event was rejected, send authoritative snapshot
          if (!res.accepted || packet.eventSeq !== afterWorld.eventSeq) {
            const reconcilePacket: CoopPacket = {
              type: 'world_snapshot',
              worldState: afterWorld,
              reason: 'seq_reconcile',
            };
            if (conn && conn.open) {
              this.safePeerSend(conn, reconcilePacket);
            }
            if (via === 'local_bridge' && fromId) {
              this.sendOverBridge(reconcilePacket, fromId);
            }
            if (via === 'cloud_relay' && fromId) {
              this.sendOverRelay(reconcilePacket, fromId, true);
            }
          }
        } else {
          if (packet.actorId === meta.localPlayerId) return;
          store.applyRemoteWorldEvent(
            packet.event,
            packet.actorId,
            packet.actorName,
            packet.snapshot,
          );
        }
        break;
      }

      case 'world_snapshot': {
        const forceApply =
          packet.reason === 'seq_reconcile' ||
          packet.reason === 'reset' ||
          packet.reason === 'qa_climax' ||
          packet.reason === 'manual';
        if (meta.isHost) {
          if (packet.reason === 'qa_climax' || packet.reason === 'manual') {
            store.applyWorldSnapshot(packet.worldState);
            this.broadcastFromHost(packet, fromId);
          }
          return;
        }
        const current = store.worldState;
        if (packet.worldState.eventSeq >= current.eventSeq || forceApply) {
          store.applyWorldSnapshot(packet.worldState);
        }
        break;
      }

      case 'chat': {
        if (this.seenMsgIds.has(packet.msgId)) return;
        this.seenMsgIds.add(packet.msgId);
        store.addChatMessage(packet.message);
        if (meta.isHost) {
          this.broadcastFromHost(packet, packet.message.senderId);
        }
        break;
      }

      case 'ping': {
        if (this.seenMsgIds.has(packet.msgId)) return;
        this.seenMsgIds.add(packet.msgId);
        store.addWorldPing(packet.ping);
        this.emitPing(packet.ping);
        if (meta.isHost) {
          this.broadcastFromHost(packet, packet.ping.senderId);
        }
        break;
      }
    }
  }

  private handleHostReceiveHello(
    profile: CoopPlayerProfile,
    via: 'peerjs' | 'cloud_relay' | 'local_bridge',
    conn?: DataConnection,
  ): void {
    const store = useGameStore.getState();
    const meta = store.sessionMeta;
    const existing = meta.players[profile.id];

    if (via === 'local_bridge') {
      this.bridgePlayerIds.add(profile.id);
    } else if (via === 'cloud_relay') {
      this.relayPlayerIds.add(profile.id);
      this.relayLastSeen.set(profile.id, Date.now());
    } else if (conn) {
      this.peerConnByPlayerId.set(profile.id, conn);
      this.playerIdByPeerConn.set(conn, profile.id);
      if (this.voiceManager.isEnabled() && this.peer) {
        this.voiceManager.callPeer(this.peer, conn.peer);
      }
    }

    // If player already joined via another transport or retried hello before welcome arrived,
    // resend welcome on this transport without duplicating the roster entry.
    if (existing) {
      const updatedState = useGameStore.getState();
      const resendWelcome: CoopPacket = {
        type: 'welcome',
        roomCode: updatedState.sessionMeta.roomCode ?? '',
        assignedColor: existing.color,
        worldState: updatedState.worldState,
        players: updatedState.sessionMeta.players,
        chatHistory: updatedState.chatMessages,
      };
      if (via === 'peerjs' && conn) {
        this.safePeerSend(conn, resendWelcome);
      } else if (via === 'cloud_relay') {
        this.sendOverRelay(resendWelcome, profile.id, true);
      } else {
        this.sendOverBridge(resendWelcome, profile.id);
      }
      store.setSessionMetaPartial({
        transportMode: this.computeTransportMode(),
      });
      return;
    }

    const currentCount = Object.keys(meta.players).length;
    if (currentCount >= meta.maxPlayers) {
      const fullPacket: CoopPacket = {
        type: 'room_full',
        maxPlayers: meta.maxPlayers,
      };
      if (via === 'peerjs' && conn) {
        this.safePeerSend(conn, fullPacket);
      } else if (via === 'cloud_relay') {
        this.sendOverRelay(fullPacket, profile.id, true);
      } else {
        this.sendOverBridge(fullPacket, profile.id);
      }
      return;
    }

    const assignedColor = this.pickAvailableColor(meta.players);
    const joinedPlayer: PlayerSnapshot = {
      id: profile.id,
      name: profile.name.trim().slice(0, 24) || 'Player',
      zone: profile.zone,
      position: [...profile.position],
      yaw: profile.yaw,
      pitch: profile.pitch,
      flashlightOn: profile.flashlightOn,
      flashlightDir: [...profile.flashlightDir],
      color: assignedColor,
      isHost: false,
      isLocal: false,
      isSpeaking: false,
      lastUpdated: Date.now(),
    };

    store.upsertPlayerSnapshot(joinedPlayer);
    this.remotePoseBuffer.set(joinedPlayer.id, cloneSnapshot(joinedPlayer));

    const updatedState = useGameStore.getState();
    const welcomePacket: CoopPacket = {
      type: 'welcome',
      roomCode: updatedState.sessionMeta.roomCode ?? '',
      assignedColor,
      worldState: updatedState.worldState,
      players: updatedState.sessionMeta.players,
      chatHistory: updatedState.chatMessages,
    };

    if (via === 'peerjs' && conn) {
      this.safePeerSend(conn, welcomePacket);
    } else if (via === 'cloud_relay') {
      this.sendOverRelay(welcomePacket, joinedPlayer.id, true);
    } else {
      this.sendOverBridge(welcomePacket, joinedPlayer.id);
    }

    // Inform all other peers about the newcomer
    this.broadcastFromHost(
      { type: 'player_joined', player: joinedPlayer },
      joinedPlayer.id,
    );

    store.showToast({
      titleKey: 'coop.toasts.joined',
      tone: 'info',
      actorName: joinedPlayer.name,
    });
  }

  private handleGuestReceiveWelcome(
    packet: Extract<CoopPacket, { type: 'welcome' }>,
    fromId?: string,
  ): void {
    const store = useGameStore.getState();
    const localId = store.sessionMeta.localPlayerId;

    // Identify host player ID from players roster or bridge sender
    const hostEntry = Object.values(packet.players).find((p) => p.isHost);
    this.hostPlayerId = hostEntry?.id ?? fromId ?? null;

    const normalizedPlayers: Record<string, PlayerSnapshot> = {};
    this.remotePoseBuffer.clear();

    for (const [id, snap] of Object.entries(packet.players)) {
      const isLocal = id === localId;
      const entry: PlayerSnapshot = {
        ...cloneSnapshot(snap),
        isLocal,
        lastUpdated: Date.now(),
      };
      normalizedPlayers[id] = entry;
      if (!isLocal) {
        this.remotePoseBuffer.set(id, cloneSnapshot(entry));
      }
    }

    store.applyWorldSnapshot(packet.worldState);
    store.setSessionMetaPartial({
      mode: 'coop',
      roomCode: packet.roomCode || store.sessionMeta.roomCode,
      isHost: false,
      connectionStatus: 'connected',
      transportMode: this.computeTransportMode(),
      errorMessage: null,
      players: normalizedPlayers,
    });

    for (const msg of packet.chatHistory) {
      if (this.seenMsgIds.has(msg.id)) continue;
      this.seenMsgIds.add(msg.id);
      store.addChatMessage(msg);
    }

    this.startCoopHeartbeat(this.sessionNonce);
    this.resolvePendingJoin();
  }

  private handlePlayerLeft(
    playerId: string,
    reason: string | undefined,
    relayFromHost: boolean,
  ): void {
    const store = useGameStore.getState();
    const existing = store.sessionMeta.players[playerId];

    this.remotePoseBuffer.delete(playerId);
    this.bridgePlayerIds.delete(playerId);
    this.relayPlayerIds.delete(playerId);
    this.relayLastSeen.delete(playerId);

    const conn = this.peerConnByPlayerId.get(playerId);
    if (conn) {
      this.peerConnByPlayerId.delete(playerId);
      this.playerIdByPeerConn.delete(conn);
      this.voiceManager.removePeer(conn.peer);
    }

    if (!existing) return;

    store.removePlayerSnapshot(playerId);
    store.showToast({
      titleKey: 'coop.toasts.left',
      tone: 'info',
      actorName: existing.name,
    });

    if (relayFromHost) {
      this.broadcastFromHost(
        { type: 'player_left', playerId, reason },
        playerId,
      );
    }
  }

  private applyIncomingPose(
    packet: Extract<CoopPacket, { type: 'pose' }>,
  ): void {
    let buffered = this.remotePoseBuffer.get(packet.playerId);
    if (!buffered) {
      const fromStore =
        useGameStore.getState().sessionMeta.players[packet.playerId];
      if (!fromStore) return;
      buffered = cloneSnapshot(fromStore);
      this.remotePoseBuffer.set(packet.playerId, buffered);
    }

    if (
      packet.timestamp !== undefined &&
      buffered.lastUpdated !== undefined &&
      packet.timestamp < buffered.lastUpdated
    ) {
      return;
    }

    const nextSpeaking = Boolean(packet.isSpeaking);
    const uiChanged =
      buffered.zone !== packet.zone ||
      buffered.flashlightOn !== packet.flashlightOn ||
      Boolean(buffered.isSpeaking) !== nextSpeaking;

    // In-place mutation: zero GC churn and zero Zustand writes on movement
    buffered.position[0] = packet.position[0];
    buffered.position[1] = packet.position[1];
    buffered.position[2] = packet.position[2];
    buffered.yaw = packet.yaw;
    buffered.pitch = packet.pitch;
    buffered.flashlightDir[0] = packet.flashlightDir[0];
    buffered.flashlightDir[1] = packet.flashlightDir[1];
    buffered.flashlightDir[2] = packet.flashlightDir[2];
    buffered.zone = packet.zone;
    buffered.flashlightOn = packet.flashlightOn;
    buffered.isSpeaking = nextSpeaking;
    buffered.lastUpdated = packet.timestamp ?? Date.now();

    if (uiChanged) {
      useGameStore.getState().upsertPlayerSnapshot(cloneSnapshot(buffered));
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Utility & Cleanup Helpers                                                */
  /* ------------------------------------------------------------------------ */

  private prepareLocalPlayer(
    playerName: string | undefined,
    isHost: boolean,
  ): string {
    const store = useGameStore.getState();
    const trimmed =
      playerName !== undefined
        ? playerName.trim().slice(0, 24)
        : store.sessionMeta.localPlayerName.trim().slice(0, 24);
    const safeName = trimmed || 'Karim';

    const localId = this.tabPlayerId;
    const existing =
      store.sessionMeta.players[localId] ??
      store.sessionMeta.players[store.sessionMeta.localPlayerId];

    const updatedLocal: PlayerSnapshot = {
      id: localId,
      name: safeName,
      zone: store.playerZone,
      position: [...this.lastLocalPose.position],
      yaw: this.lastLocalPose.yaw,
      pitch: this.lastLocalPose.pitch,
      flashlightOn: store.flashlightOn,
      flashlightDir: [...this.lastLocalPose.flashlightDir],
      color: existing?.color ?? COOP_PLAYER_COLORS[0],
      isHost,
      isLocal: true,
      isSpeaking: false,
      lastUpdated: Date.now(),
    };

    store.setSessionMetaPartial({
      localPlayerId: localId,
      localPlayerName: safeName,
      players: { [localId]: updatedLocal },
    });

    return safeName;
  }

  private buildLocalPlayerSnapshot(
    name: string,
    color: string,
    isHost: boolean,
  ): PlayerSnapshot {
    const store = useGameStore.getState();
    return {
      id: this.tabPlayerId,
      name,
      zone: store.playerZone,
      position: [...this.lastLocalPose.position],
      yaw: this.lastLocalPose.yaw,
      pitch: this.lastLocalPose.pitch,
      flashlightOn: store.flashlightOn,
      flashlightDir: [...this.lastLocalPose.flashlightDir],
      color,
      isHost,
      isLocal: true,
      isSpeaking: this.voiceManager.isSpeaking(),
      lastUpdated: Date.now(),
    };
  }

  private buildLocalProfile(name: string): CoopPlayerProfile {
    const store = useGameStore.getState();
    return {
      id: this.tabPlayerId,
      name,
      zone: store.playerZone,
      position: [...this.lastLocalPose.position],
      yaw: this.lastLocalPose.yaw,
      pitch: this.lastLocalPose.pitch,
      flashlightOn: store.flashlightOn,
      flashlightDir: [...this.lastLocalPose.flashlightDir],
    };
  }

  private pickAvailableColor(
    players: Record<string, PlayerSnapshot>,
  ): string {
    const used = new Set(Object.values(players).map((p) => p.color));
    for (const color of COOP_PLAYER_COLORS) {
      if (!used.has(color)) return color;
    }
    return COOP_PLAYER_COLORS[
      Object.keys(players).length % COOP_PLAYER_COLORS.length
    ];
  }

  private computeTransportMode(): CoopTransportMode {
    const hasBridge = this.bridge !== null;
    const hasRelay = this.relay !== null && this.relay.isConnected();
    const meta = useGameStore.getState().sessionMeta;
    const hasPeer = meta.isHost
      ? this.peerOpen
      : Boolean(this.hostConn && this.hostConn.open);

    if (hasPeer && hasRelay) return 'hybrid';
    if (hasPeer) return 'peerjs';
    if (hasRelay) return 'cloud_relay';
    if (hasBridge) return 'local_bridge';
    return 'none';
  }

  private getConnectedPeerJsIds(): string[] {
    const ids: string[] = [];
    const meta = useGameStore.getState().sessionMeta;
    if (meta.isHost) {
      for (const conn of this.peerConnByPlayerId.values()) {
        if (conn.open && conn.peer) {
          ids.push(conn.peer);
        }
      }
    } else if (this.hostConn && this.hostConn.open && this.hostConn.peer) {
      ids.push(this.hostConn.peer);
    }
    return ids;
  }

  private handleLocalSpeakingChange(speaking: boolean): void {
    const store = useGameStore.getState();
    const meta = store.sessionMeta;
    const localPlayer = meta.players[meta.localPlayerId];
    if (localPlayer && Boolean(localPlayer.isSpeaking) !== speaking) {
      store.upsertPlayerSnapshot({
        ...localPlayer,
        isSpeaking: speaking,
      });
    }

    if (meta.mode === 'coop' && meta.connectionStatus === 'connected') {
      const now = Date.now();
      this.lastPoseSentAt = now;
      this.lastSentPose = {
        ...this.lastLocalPose,
        isSpeaking: speaking,
      };
      this.sendOutgoingPacket({
        type: 'pose',
        playerId: meta.localPlayerId,
        position: this.lastLocalPose.position,
        yaw: this.lastLocalPose.yaw,
        pitch: this.lastLocalPose.pitch,
        zone: this.lastLocalPose.zone,
        flashlightOn: this.lastLocalPose.flashlightOn,
        flashlightDir: this.lastLocalPose.flashlightDir,
        isSpeaking: speaking,
        timestamp: now,
      });
    }
  }

  private emitPing(ping: CoopWorldPing): void {
    for (const cb of this.pingListeners) {
      try {
        cb(ping);
      } catch {
        // Isolate listener failures
      }
    }
  }

  private nextMsgId(prefix: string): string {
    this.msgCounter += 1;
    return `${prefix}-${this.tabPlayerId}-${this.msgCounter}`;
  }

  private sendLeaveSignalOnly(): void {
    const meta = useGameStore.getState().sessionMeta;
    if (meta.mode !== 'coop') return;

    if (meta.isHost) {
      const leavePacket: CoopPacket = {
        type: 'host_closed',
        reason: 'host_left',
      };
      this.broadcastFromHost(leavePacket, undefined, { skipRelay: true });
      this.relay?.leave(leavePacket);
    } else {
      const leavePacket: CoopPacket = {
        type: 'player_left',
        playerId: meta.localPlayerId,
        reason: 'left',
      };
      this.sendOverBridge(leavePacket, this.hostPlayerId ?? undefined);
      if (this.hostConn && this.hostConn.open) {
        this.safePeerSend(this.hostConn, leavePacket);
      }
      this.relay?.leave(leavePacket);
    }
  }

  private teardownRoomInternal(resetStore: boolean): void {
    this.sessionNonce += 1;
    this.resolvePendingJoin();
    this.teardownTransports();
    this.remotePoseBuffer.clear();
    this.seenMsgIds.clear();
    this.lastSentPose = null;
    this.lastPoseSentAt = 0;
    this.hostPlayerId = null;

    if (resetStore) {
      useGameStore.getState().resetSessionToSolo();
    }
  }

  private teardownTransports(): void {
    this.voiceManager.disable();

    for (const conn of this.peerConnByPlayerId.values()) {
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    this.peerConnByPlayerId.clear();
    this.playerIdByPeerConn.clear();
    this.bridgePlayerIds.clear();
    this.relayPlayerIds.clear();
    this.relayLastSeen.clear();

    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.joinHelloTimer !== null) {
      clearInterval(this.joinHelloTimer);
      this.joinHelloTimer = null;
    }

    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch {
        // Ignore
      }
      this.hostConn = null;
    }

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }
    this.peerOpen = false;

    if (this.relay) {
      try {
        this.relay.close();
      } catch {
        // Ignore
      }
      this.relay = null;
    }

    if (this.bridge) {
      try {
        this.bridge.close();
      } catch {
        // Ignore
      }
      this.bridge = null;
    }
  }

  private resolvePendingJoin(): void {
    if (this.pendingJoinTimer !== null) {
      clearTimeout(this.pendingJoinTimer);
      this.pendingJoinTimer = null;
    }
    if (this.joinHelloTimer !== null) {
      clearInterval(this.joinHelloTimer);
      this.joinHelloTimer = null;
    }
    if (this.pendingJoinResolve) {
      const fn = this.pendingJoinResolve;
      this.pendingJoinResolve = null;
      fn();
    }
  }
}

export const coopManager: CoopManagerAPI = new CoopManager();
