import type { CoopPacket } from '../types/game';

/**
 * Rock-solid HTTPS Co-op Relay client backed by Vercel `/api/coop`.
 *
 * Runs exclusively over standard HTTPS port 443 (`fetch`), completely bypassing
 * WebRTC UDP blocks, CGNAT, Symmetric NAT, and blocked non-standard WebSocket ports.
 */

const SYNC_INTERVAL_MS = 220;
const FLUSH_DEBOUNCE_MS = 25;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_CONSECUTIVE_ERRORS = 12;

export interface HttpRelayEnvelope {
  fromId: string;
  toId?: string;
  packet: CoopPacket;
}

export interface HttpRelayHandlers {
  onStatusChange: (connected: boolean) => void;
  onEnvelope: (envelope: HttpRelayEnvelope) => void;
  onFatalError?: (reason: 'room_not_found' | 'room_full') => void;
}

interface OutgoingQueueItem {
  toId?: string;
  packet: CoopPacket;
}

interface CoopApiResponse {
  ok: boolean;
  reason?: string;
  room?: string;
  hostId?: string;
  closed?: boolean;
  members?: string[];
  envelopes?: HttpRelayEnvelope[];
  nextCursors?: Record<string, number>;
  nextPoseTimestamps?: Record<string, number>;
}

// Default production Vercel relay endpoint (used automatically from GitHub Pages & local dev)
const FALLBACK_VERCEL_API_URL =
  'https://the-forgotten-parcel-relay.vercel.app/api/coop';

export function resolveCoopApiUrl(): string {
  const envUrl = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  )?.env?.VITE_COOP_API_URL;
  if (envUrl && envUrl.trim()) {
    return envUrl.trim();
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host.endsWith('.vercel.app')) {
      return '/api/coop';
    }
    if (host === 'localhost' || host === '127.0.0.1') {
      // Allow local Vite preview to also talk to Vercel relay unless running `vercel dev`
      return FALLBACK_VERCEL_API_URL;
    }
  }
  return FALLBACK_VERCEL_API_URL;
}

export class HttpRelayTransport {
  private readonly apiUrl: string;
  private readonly roomCode: string;
  private readonly playerId: string;
  private readonly handlers: HttpRelayHandlers;

  private connected = false;
  private closed = false;
  private inFlight = false;
  private flushRequested = false;
  private consecutiveErrors = 0;

  private pendingPose: CoopPacket | null = null;
  private outgoingQueue: OutgoingQueueItem[] = [];
  private cursors: Record<string, number> = {};
  private poseTimestamps: Record<string, number> = {};

  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    roomCode: string,
    playerId: string,
    handlers: HttpRelayHandlers,
  ) {
    this.apiUrl = resolveCoopApiUrl();
    this.roomCode = roomCode;
    this.playerId = playerId;
    this.handlers = handlers;
  }

  public isConnected(): boolean {
    return this.connected && !this.closed;
  }

  public async create(): Promise<{ ok: boolean; reason?: string }> {
    const res = await this.post({
      action: 'create',
      room: this.roomCode,
      playerId: this.playerId,
    });
    if (res.ok && !this.closed) {
      this.setConnected(true);
      this.startLoop();
    }
    return { ok: res.ok, reason: res.reason };
  }

  public async join(
    initialHello?: CoopPacket,
  ): Promise<{ ok: boolean; reason?: string }> {
    const outgoing: OutgoingQueueItem[] = initialHello
      ? [{ toId: '__host__', packet: initialHello }]
      : [];
    const res = await this.post({
      action: 'join',
      room: this.roomCode,
      playerId: this.playerId,
      outgoing,
      cursors: this.cursors,
      poseTimestamps: this.poseTimestamps,
    });

    if (res.ok && !this.closed) {
      this.setConnected(true);
      this.applySyncResponse(res);
      this.startLoop();
    } else if (
      !this.closed &&
      (res.reason === 'room_not_found' || res.reason === 'room_full')
    ) {
      this.handlers.onFatalError?.(res.reason);
    }

    return { ok: res.ok, reason: res.reason };
  }

  public send(packet: CoopPacket, toId?: string): void {
    if (this.closed) return;

    if (packet.type === 'pose') {
      // Always keep only the freshest pose so traffic stays minimal
      this.pendingPose = packet;
      return;
    }

    this.outgoingQueue.push({ toId, packet });
    if (this.outgoingQueue.length > 32) {
      this.outgoingQueue = this.outgoingQueue.slice(-32);
    }
    this.scheduleImmediateFlush();
  }

  public leave(finalPacket?: CoopPacket): void {
    if (this.closed) return;
    this.closed = true;
    this.stopTimers();
    this.setConnected(false);

    const payload = JSON.stringify({
      action: 'leave',
      room: this.roomCode,
      playerId: this.playerId,
      outgoing: finalPacket ? [{ packet: finalPacket }] : [],
    });

    try {
      if (typeof fetch !== 'undefined') {
        void fetch(this.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // Ignore during unload
    }
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopTimers();
    this.setConnected(false);
  }

  private startLoop(): void {
    this.stopTimers();
    this.syncTimer = setInterval(() => {
      void this.syncNow();
    }, SYNC_INTERVAL_MS);
  }

  private scheduleImmediateFlush(): void {
    if (this.closed || !this.connected) return;
    if (this.inFlight) {
      this.flushRequested = true;
      return;
    }
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.syncNow();
    }, FLUSH_DEBOUNCE_MS);
  }

  private async syncNow(): Promise<void> {
    if (this.closed || !this.connected || this.inFlight) return;
    this.inFlight = true;
    this.flushRequested = false;

    const poseToSend = this.pendingPose;
    this.pendingPose = null;

    const batch = this.outgoingQueue.splice(0, 16);

    try {
      const res = await this.post({
        action: 'sync',
        room: this.roomCode,
        playerId: this.playerId,
        pose: poseToSend,
        outgoing: batch,
        cursors: this.cursors,
        poseTimestamps: this.poseTimestamps,
      });

      if (this.closed) return;

      if (res.ok) {
        this.consecutiveErrors = 0;
        this.setConnected(true);
        this.applySyncResponse(res);
      } else {
        // Put discrete packets back at the front if transient failure
        if (batch.length > 0 && res.reason !== 'room_not_found') {
          this.outgoingQueue.unshift(...batch);
        }
        this.consecutiveErrors += 1;
        if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          this.setConnected(false);
        }
      }
    } finally {
      this.inFlight = false;
      if (
        !this.closed &&
        this.connected &&
        (this.flushRequested || this.outgoingQueue.length > 0)
      ) {
        this.scheduleImmediateFlush();
      }
    }
  }

  private applySyncResponse(res: CoopApiResponse): void {
    if (res.nextCursors) {
      this.cursors = res.nextCursors;
    }
    if (res.nextPoseTimestamps) {
      this.poseTimestamps = res.nextPoseTimestamps;
    }
    if (Array.isArray(res.envelopes)) {
      for (const env of res.envelopes) {
        if (!env || !env.packet) continue;
        this.handlers.onEnvelope(env);
      }
    }
  }

  private async post(body: Record<string, unknown>): Promise<CoopApiResponse> {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      : null;

    try {
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: controller?.signal,
      });

      const data = (await response.json().catch(() => ({}))) as CoopApiResponse;
      if (!response.ok) {
        return {
          ok: false,
          reason: data.reason || `http_${response.status}`,
        };
      }
      return data;
    } catch {
      return { ok: false, reason: 'network_error' };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private stopTimers(): void {
    if (this.syncTimer !== null) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private setConnected(next: boolean): void {
    if (this.connected !== next) {
      this.connected = next;
      this.handlers.onStatusChange(next);
    }
  }
}
