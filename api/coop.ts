import { getCache, metric } from '@vercel/functions';

declare const process: { env: Record<string, string | undefined> };

/**
 * Stateless, per-region HTTPS Co-op Relay for "The Forgotten Parcel".
 *
 * Uses per-player outbox keys (`p:<room>:<playerId>`) + a room roster key (`m:<room>`)
 * backed by Vercel Runtime Cache (`fra1`) with an in-instance write-through merge layer
 * for instant read-after-write consistency on Fluid Compute.
 */

const ROOM_CODE_RE = /^[A-Z0-9]{4,8}$/;
const PLAYER_ID_RE = /^[a-zA-Z0-9_-]{3,40}$/;

const ROOM_TTL_SECONDS = 7200;
const OUTBOX_TTL_SECONDS = 900;
const MEMBER_STALE_MS = 45000;
const MAX_ROOM_PLAYERS = 4;
const MAX_OUTGOING_BATCH = 16;
const MAX_OUTBOX_MESSAGES = 48;
const MAX_BODY_BYTES = 96 * 1024;
const HOT_CACHE_MAX_ENTRIES = 512;

interface StoredMessage {
  seq: number;
  ts: number;
  toId?: string;
  packet: Record<string, unknown>;
}

interface PlayerOutbox {
  playerId: string;
  updatedAt: number;
  lastSeq: number;
  pose: Record<string, unknown> | null;
  messages: StoredMessage[];
}

interface RoomMeta {
  room: string;
  hostId: string;
  createdAt: number;
  updatedAt: number;
  closed?: boolean;
  memberIds: string[];
}

interface OutgoingItem {
  toId?: string;
  packet: Record<string, unknown>;
}

interface CoopRequestBody {
  action?: 'create' | 'join' | 'sync' | 'leave';
  room?: string;
  playerId?: string;
  pose?: Record<string, unknown> | null;
  outgoing?: OutgoingItem[];
  cursors?: Record<string, number>;
  poseTimestamps?: Record<string, number>;
}

const hotCache = new Map<string, { value: unknown; expiresAt: number }>();

function getHot<T>(key: string): T | null {
  const entry = hotCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    hotCache.delete(key);
    return null;
  }
  return entry.value as T;
}

function setHot(key: string, value: unknown, ttlSeconds: number): void {
  if (hotCache.size >= HOT_CACHE_MAX_ENTRIES) {
    const oldest = hotCache.keys().next().value;
    if (oldest !== undefined) hotCache.delete(oldest);
  }
  hotCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

function getRemoteCache() {
  return process.env.VERCEL === '1'
    ? getCache({ namespace: 'fp-coop-v1' })
    : null;
}

function mergeRoomMeta(a: RoomMeta | null, b: RoomMeta | null): RoomMeta | null {
  if (!a) return b;
  if (!b) return a;
  const newer = (a.updatedAt ?? a.createdAt) >= (b.updatedAt ?? b.createdAt) ? a : b;
  const older = newer === a ? b : a;
  // If same room session, union members unless explicitly closed; if newer room recreated, prefer newer
  if (Math.abs(newer.createdAt - older.createdAt) > 5000) {
    return newer;
  }
  return {
    ...newer,
    closed: Boolean(newer.closed || older.closed),
    memberIds: Array.from(new Set([...older.memberIds, ...newer.memberIds])),
  };
}

function mergeOutbox(
  a: PlayerOutbox | null,
  b: PlayerOutbox | null,
): PlayerOutbox | null {
  if (!a) return b;
  if (!b) return a;
  if (a.lastSeq !== b.lastSeq) {
    return a.lastSeq > b.lastSeq ? a : b;
  }
  return a.updatedAt >= b.updatedAt ? a : b;
}

async function readRoomMeta(room: string): Promise<RoomMeta | null> {
  const key = metaKey(room);
  const local = getHot<RoomMeta>(key);
  const remote = getRemoteCache();
  if (!remote) return local;
  const cached = ((await remote.get(key)) as RoomMeta | null | undefined) ?? null;
  const merged = mergeRoomMeta(local, cached);
  if (merged) {
    setHot(key, merged, ROOM_TTL_SECONDS);
  }
  return merged;
}

async function writeRoomMeta(meta: RoomMeta, ttlSeconds = ROOM_TTL_SECONDS): Promise<void> {
  const key = metaKey(meta.room);
  setHot(key, meta, ttlSeconds);
  const remote = getRemoteCache();
  if (remote) {
    await remote.set(key, meta, { ttl: ttlSeconds });
  }
}

async function readOutbox(room: string, playerId: string): Promise<PlayerOutbox | null> {
  const key = outboxKey(room, playerId);
  const local = getHot<PlayerOutbox>(key);
  const remote = getRemoteCache();
  if (!remote) return local;
  const cached =
    ((await remote.get(key)) as PlayerOutbox | null | undefined) ?? null;
  const merged = mergeOutbox(local, cached);
  if (merged) {
    setHot(key, merged, OUTBOX_TTL_SECONDS);
  }
  return merged;
}

async function writeOutbox(
  room: string,
  playerId: string,
  outbox: PlayerOutbox,
): Promise<void> {
  const key = outboxKey(room, playerId);
  setHot(key, outbox, OUTBOX_TTL_SECONDS);
  const remote = getRemoteCache();
  if (remote) {
    await remote.set(key, outbox, { ttl: OUTBOX_TTL_SECONDS });
  }
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
};

function jsonResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: CORS_HEADERS });
}

function metaKey(room: string): string {
  return `m:${room}`;
}

function outboxKey(room: string, playerId: string): string {
  return `p:${room}:${playerId}`;
}

function isPlainPacket(val: unknown): val is Record<string, unknown> {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    !Array.isArray(val) &&
    typeof (val as { type?: unknown }).type === 'string'
  );
}

async function appendOutgoingToOutbox(
  room: string,
  playerId: string,
  pose: Record<string, unknown> | null | undefined,
  outgoing: OutgoingItem[] | undefined,
  now: number,
): Promise<PlayerOutbox> {
  const existing = await readOutbox(room, playerId);
  const outbox: PlayerOutbox = existing
    ? {
        ...existing,
        messages: [...existing.messages],
      }
    : {
        playerId,
        updatedAt: now,
        lastSeq: 0,
        pose: null,
        messages: [],
      };

  outbox.updatedAt = now;
  if (pose && isPlainPacket(pose)) {
    outbox.pose = pose;
  }

  if (Array.isArray(outgoing) && outgoing.length > 0) {
    const capped = outgoing.slice(0, MAX_OUTGOING_BATCH);
    for (const item of capped) {
      if (!item || !isPlainPacket(item.packet)) continue;
      const toId =
        typeof item.toId === 'string' && item.toId.length <= 40
          ? item.toId
          : undefined;
      outbox.lastSeq += 1;
      outbox.messages.push({
        seq: outbox.lastSeq,
        ts: now,
        toId,
        packet: item.packet,
      });
    }
    if (outbox.messages.length > MAX_OUTBOX_MESSAGES) {
      outbox.messages = outbox.messages.slice(-MAX_OUTBOX_MESSAGES);
    }
  }

  await writeOutbox(room, playerId, outbox);
  return outbox;
}

async function collectPeerEnvelopes(
  meta: RoomMeta,
  selfId: string,
  cursors: Record<string, number>,
  poseTimestamps: Record<string, number>,
): Promise<{
  envelopes: Array<{ fromId: string; toId?: string; packet: Record<string, unknown> }>;
  nextCursors: Record<string, number>;
  nextPoseTimestamps: Record<string, number>;
}> {
  const otherIds = meta.memberIds.filter((id) => id !== selfId);
  const isHost = meta.hostId === selfId;
  const envelopes: Array<{
    fromId: string;
    toId?: string;
    packet: Record<string, unknown>;
  }> = [];
  const nextCursors: Record<string, number> = { ...cursors };
  const nextPoseTimestamps: Record<string, number> = { ...poseTimestamps };

  if (otherIds.length === 0) {
    return { envelopes, nextCursors, nextPoseTimestamps };
  }

  const outboxes = await Promise.all(
    otherIds.map((id) => readOutbox(meta.room, id)),
  );

  const now = Date.now();

  for (let i = 0; i < otherIds.length; i++) {
    const otherId = otherIds[i];
    const box = outboxes[i];
    if (!box) continue;

    const lastSeenSeq = typeof cursors[otherId] === 'number' ? cursors[otherId] : 0;
    let maxSeq = lastSeenSeq;

    for (const msg of box.messages) {
      if (msg.seq <= lastSeenSeq) continue;
      if (msg.seq > maxSeq) maxSeq = msg.seq;

      if (msg.toId) {
        const isForMe =
          msg.toId === selfId || (msg.toId === '__host__' && isHost);
        if (!isForMe) continue;
      }

      envelopes.push({
        fromId: otherId,
        toId: msg.toId,
        packet: msg.packet,
      });
    }

    if (maxSeq > lastSeenSeq) {
      nextCursors[otherId] = maxSeq;
    }

    if (box.pose && now - box.updatedAt < MEMBER_STALE_MS) {
      const poseTs =
        typeof box.pose.timestamp === 'number' ? box.pose.timestamp : box.updatedAt;
      const lastPoseTs =
        typeof poseTimestamps[otherId] === 'number' ? poseTimestamps[otherId] : 0;
      if (poseTs > lastPoseTs) {
        nextPoseTimestamps[otherId] = poseTs;
        envelopes.push({
          fromId: otherId,
          packet: box.pose,
        });
      }
    }
  }

  return { envelopes, nextCursors, nextPoseTimestamps };
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function GET(): Response {
  return jsonResponse({
    ok: true,
    service: 'fp-coop-relay',
    region: process.env.VERCEL_REGION ?? 'local',
    runtimeCache: process.env.VERCEL === '1',
  });
}

export async function POST(request: Request): Promise<Response> {
  const startedAt = performance.now();
  let action = 'unknown';
  let outcome = 'success';

  try {
    const rawText = await request.text();
    if (rawText.length > MAX_BODY_BYTES) {
      outcome = 'payload_too_large';
      return jsonResponse({ ok: false, reason: 'payload_too_large' }, 413);
    }

    let body: CoopRequestBody;
    try {
      body = JSON.parse(rawText) as CoopRequestBody;
    } catch {
      outcome = 'invalid_json';
      return jsonResponse({ ok: false, reason: 'invalid_json' }, 400);
    }

    action = typeof body.action === 'string' ? body.action : 'unknown';
    const room =
      typeof body.room === 'string' ? body.room.trim().toUpperCase() : '';
    const playerId = typeof body.playerId === 'string' ? body.playerId.trim() : '';

    if (!ROOM_CODE_RE.test(room) || !PLAYER_ID_RE.test(playerId)) {
      outcome = 'invalid_params';
      return jsonResponse({ ok: false, reason: 'invalid_params' }, 400);
    }

    const now = Date.now();
    const cursors =
      body.cursors && typeof body.cursors === 'object' ? body.cursors : {};
    const poseTimestamps =
      body.poseTimestamps && typeof body.poseTimestamps === 'object'
        ? body.poseTimestamps
        : {};

    if (action === 'create') {
      const meta: RoomMeta = {
        room,
        hostId: playerId,
        createdAt: now,
        updatedAt: now,
        closed: false,
        memberIds: [playerId],
      };
      await Promise.all([
        writeRoomMeta(meta),
        appendOutgoingToOutbox(room, playerId, body.pose, body.outgoing, now),
      ]);
      return jsonResponse({
        ok: true,
        room,
        hostId: meta.hostId,
        members: meta.memberIds,
        envelopes: [],
        nextCursors: cursors,
        nextPoseTimestamps: poseTimestamps,
      });
    }

    const meta = await readRoomMeta(room);

    if (action === 'join') {
      if (!meta || meta.closed) {
        outcome = 'room_not_found';
        return jsonResponse({ ok: false, reason: 'room_not_found' }, 404);
      }

      let memberIds = Array.from(new Set(meta.memberIds));
      if (!memberIds.includes(playerId) && memberIds.length >= MAX_ROOM_PLAYERS) {
        const boxes = await Promise.all(
          memberIds.map((id) => readOutbox(room, id)),
        );
        memberIds = memberIds.filter((id, idx) => {
          if (id === meta.hostId) return true;
          const b = boxes[idx];
          return Boolean(b && now - b.updatedAt < MEMBER_STALE_MS);
        });
      }

      if (!memberIds.includes(playerId)) {
        if (memberIds.length >= MAX_ROOM_PLAYERS) {
          outcome = 'room_full';
          return jsonResponse({ ok: false, reason: 'room_full' }, 409);
        }
        memberIds.push(playerId);
      }

      const nextMeta: RoomMeta = { ...meta, updatedAt: now, memberIds };
      await Promise.all([
        writeRoomMeta(nextMeta),
        appendOutgoingToOutbox(room, playerId, body.pose, body.outgoing, now),
      ]);

      const pulled = await collectPeerEnvelopes(
        nextMeta,
        playerId,
        cursors,
        poseTimestamps,
      );

      return jsonResponse({
        ok: true,
        room,
        hostId: nextMeta.hostId,
        members: nextMeta.memberIds,
        ...pulled,
      });
    }

    if (action === 'sync') {
      if (!meta) {
        outcome = 'room_not_found';
        return jsonResponse({ ok: false, reason: 'room_not_found' }, 404);
      }

      let activeMeta = meta;
      if (!meta.closed && !meta.memberIds.includes(playerId)) {
        if (meta.memberIds.length < MAX_ROOM_PLAYERS + 2) {
          activeMeta = {
            ...meta,
            updatedAt: now,
            memberIds: [...meta.memberIds, playerId],
          };
          await writeRoomMeta(activeMeta);
        }
      }

      await appendOutgoingToOutbox(room, playerId, body.pose, body.outgoing, now);

      const pulled = await collectPeerEnvelopes(
        activeMeta,
        playerId,
        cursors,
        poseTimestamps,
      );

      if (
        activeMeta.closed &&
        activeMeta.hostId !== playerId &&
        !pulled.envelopes.some((e) => e.packet.type === 'host_closed')
      ) {
        pulled.envelopes.push({
          fromId: activeMeta.hostId,
          packet: { type: 'host_closed', reason: 'host_left' },
        });
      }

      return jsonResponse({
        ok: true,
        room,
        hostId: activeMeta.hostId,
        closed: Boolean(activeMeta.closed),
        members: activeMeta.memberIds,
        ...pulled,
      });
    }

    if (action === 'leave') {
      if (meta) {
        await appendOutgoingToOutbox(room, playerId, null, body.outgoing, now);
        if (meta.hostId === playerId) {
          await writeRoomMeta({ ...meta, updatedAt: now, closed: true }, 120);
        } else {
          const remaining = meta.memberIds.filter((id) => id !== playerId);
          await writeRoomMeta({ ...meta, updatedAt: now, memberIds: remaining });
        }
      }
      return jsonResponse({ ok: true });
    }

    outcome = 'invalid_action';
    return jsonResponse({ ok: false, reason: 'invalid_action' }, 400);
  } catch (err) {
    outcome = 'error';
    console.error('[api/coop] handler error:', err);
    return jsonResponse({ ok: false, reason: 'internal_error' }, 500);
  } finally {
    metric('coop.api.request', 1, { action, outcome });
    metric('coop.api.duration_ms', Math.round(performance.now() - startedAt), {
      action,
      outcome,
    });
  }
}
