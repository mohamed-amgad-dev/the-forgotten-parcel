import type { CoopPacket } from '../types/game';

/**
 * Lightweight, zero-dependency MQTT 3.1.1 over WebSocket (WSS) room relay.
 *
 * Why this exists alongside PeerJS WebRTC P2P:
 * Many home ISPs and 4G/5G mobile networks (especially behind CGNAT / Symmetric NAT)
 * block direct WebRTC UDP hole punching, and public anonymous TURN servers are
 * frequently deprecated or overloaded. Outbound TLS WebSockets (WSS) traverse
 * every consumer NAT/firewall reliably with ~70-120 ms latency.
 *
 * Connects to two independent public WSS MQTT brokers in parallel so even if one
 * broker or port is unreachable on a player's ISP, the other connects seamlessly.
 */

const BROKER_URLS = [
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
] as const;

const TOPIC_PREFIX = 'fp-v1/room/';
const KEEPALIVE_SEC = 45;
const PING_INTERVAL_MS = 25000;
const MAX_RECONNECT_ATTEMPTS = 5;
const MAX_PAYLOAD_BYTES = 131072; // 128 KB safety cap

export interface RelayEnvelope {
  __fpRelay: 1;
  room: string;
  fromId: string;
  toId?: string;
  packet: CoopPacket;
}

export interface MqttRelayHandlers {
  onReady: () => void;
  onStatusChange: (connected: boolean) => void;
  onEnvelope: (envelope: RelayEnvelope) => void;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeRemainingLength(length: number): number[] {
  const bytes: number[] = [];
  let value = length;
  do {
    let digit = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) {
      digit |= 0x80;
    }
    bytes.push(digit);
  } while (value > 0);
  return bytes;
}

function encodeUtf8String(str: string): Uint8Array<ArrayBuffer> {
  const utf8 = textEncoder.encode(str);
  const out = new Uint8Array(new ArrayBuffer(2 + utf8.length));
  out[0] = (utf8.length >> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function buildConnectPacket(clientId: string): Uint8Array<ArrayBuffer> {
  const protocolName = encodeUtf8String('MQTT');
  const flags = new Uint8Array([
    0x04, // Protocol Level 4 (MQTT 3.1.1)
    0x02, // Clean Session
    (KEEPALIVE_SEC >> 8) & 0xff,
    KEEPALIVE_SEC & 0xff,
  ]);
  const idBytes = encodeUtf8String(clientId);
  const body = concatBytes([protocolName, flags, idBytes]);
  const header = new Uint8Array([0x10, ...encodeRemainingLength(body.length)]);
  return concatBytes([header, body]);
}

function buildSubscribePacket(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const pid = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8String(topic);
  const qos = new Uint8Array([0x00]); // QoS 0
  const body = concatBytes([pid, topicBytes, qos]);
  const header = new Uint8Array([0x82, ...encodeRemainingLength(body.length)]);
  return concatBytes([header, body]);
}

function buildPublishPacket(
  topic: string,
  payloadStr: string,
): Uint8Array<ArrayBuffer> | null {
  const payloadBytes = textEncoder.encode(payloadStr);
  if (payloadBytes.length > MAX_PAYLOAD_BYTES) {
    return null;
  }
  const topicBytes = encodeUtf8String(topic);
  const body = concatBytes([topicBytes, payloadBytes]);
  const header = new Uint8Array([0x30, ...encodeRemainingLength(body.length)]);
  return concatBytes([header, body]);
}

const PINGREQ_PACKET = new Uint8Array([0xc0, 0x00]);
const DISCONNECT_PACKET = new Uint8Array([0xe0, 0x00]);

function isRelayEnvelope(data: unknown, expectedRoom: string): data is RelayEnvelope {
  if (!data || typeof data !== 'object') return false;
  const env = data as Partial<RelayEnvelope>;
  return (
    env.__fpRelay === 1 &&
    env.room === expectedRoom &&
    typeof env.fromId === 'string' &&
    Boolean(env.packet) &&
    typeof env.packet === 'object' &&
    typeof (env.packet as { type?: unknown }).type === 'string'
  );
}

interface BrokerSlot {
  index: number;
  url: string;
  ws: WebSocket | null;
  subscribed: boolean;
  pingTimer: ReturnType<typeof setInterval> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempts: number;
}

export class MqttRelayTransport {
  private readonly roomCode: string;
  private readonly topic: string;
  private readonly clientPrefix: string;
  private readonly handlers: MqttRelayHandlers;

  private readonly slots: BrokerSlot[];
  private preferredBrokerIndex = 0;
  private closed = false;
  private readyFired = false;
  private lastReportedConnected = false;

  constructor(
    roomCode: string,
    localPlayerId: string,
    handlers: MqttRelayHandlers,
  ) {
    this.roomCode = roomCode;
    this.topic = `${TOPIC_PREFIX}${roomCode}`;
    const safeSuffix = localPlayerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12);
    const rand = Math.random().toString(36).slice(2, 6);
    this.clientPrefix = `fp-${safeSuffix}-${rand}`;
    this.handlers = handlers;

    this.slots = BROKER_URLS.map((url, index) => ({
      index,
      url,
      ws: null,
      subscribed: false,
      pingTimer: null,
      reconnectTimer: null,
      reconnectAttempts: 0,
    }));

    for (const slot of this.slots) {
      this.connectSlot(slot);
    }
  }

  public isConnected(): boolean {
    return this.slots.some(
      (s) => s.subscribed && s.ws !== null && s.ws.readyState === WebSocket.OPEN,
    );
  }

  /**
   * Publish an envelope to the room topic.
   * Control packets (`allBrokers = true`) fan out across all subscribed brokers
   * for instant cross-ISP delivery; high-frequency pose packets use one active broker.
   */
  public publish(
    fromId: string,
    packet: CoopPacket,
    toId?: string,
    allBrokers = false,
  ): boolean {
    if (this.closed) return false;
    const envelope: RelayEnvelope = {
      __fpRelay: 1,
      room: this.roomCode,
      fromId,
      toId,
      packet,
    };

    let serialized: string;
    try {
      serialized = JSON.stringify(envelope);
    } catch {
      return false;
    }

    const frame = buildPublishPacket(this.topic, serialized);
    if (!frame) return false;

    let sent = false;

    if (allBrokers) {
      for (const slot of this.slots) {
        if (this.trySendFrame(slot, frame)) {
          sent = true;
        }
      }
      return sent;
    }

    const preferred = this.slots[this.preferredBrokerIndex];
    if (preferred && this.trySendFrame(preferred, frame)) {
      return true;
    }

    for (const slot of this.slots) {
      if (slot.index === this.preferredBrokerIndex) continue;
      if (this.trySendFrame(slot, frame)) {
        this.preferredBrokerIndex = slot.index;
        return true;
      }
    }

    return false;
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;

    for (const slot of this.slots) {
      this.cleanupSlot(slot, true);
    }
    this.notifyConnectionState();
  }

  private trySendFrame(slot: BrokerSlot, frame: Uint8Array<ArrayBuffer>): boolean {
    if (!slot.subscribed || !slot.ws || slot.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      slot.ws.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  private connectSlot(slot: BrokerSlot): void {
    if (this.closed || typeof WebSocket === 'undefined') return;
    this.cleanupSlot(slot, false);

    try {
      const ws = new WebSocket(slot.url, 'mqtt');
      ws.binaryType = 'arraybuffer';
      slot.ws = ws;

      ws.onopen = () => {
        if (this.closed || slot.ws !== ws) {
          try {
            ws.close();
          } catch {
            // Ignore
          }
          return;
        }
        const clientId = `${this.clientPrefix}-${slot.index}`.slice(0, 23);
        try {
          ws.send(buildConnectPacket(clientId));
        } catch {
          // Ignore send failure; onclose handles retry
        }
      };

      ws.onmessage = (ev: MessageEvent) => {
        if (this.closed || slot.ws !== ws) return;
        if (ev.data instanceof ArrayBuffer) {
          this.handleMqttFrame(slot, new Uint8Array(ev.data));
        }
      };

      ws.onerror = () => {
        // onclose will handle cleanup and bounded retry
      };

      ws.onclose = () => {
        if (slot.ws !== ws) return;
        this.cleanupSlot(slot, false);
        this.notifyConnectionState();
        this.scheduleReconnect(slot);
      };
    } catch {
      this.scheduleReconnect(slot);
    }
  }

  private handleMqttFrame(slot: BrokerSlot, data: Uint8Array): void {
    let offset = 0;

    while (offset + 2 <= data.length) {
      const headerByte = data[offset];
      const packetType = headerByte >> 4;
      const qos = (headerByte >> 1) & 0x03;

      // Decode variable-length Remaining Length (1..4 bytes)
      let multiplier = 1;
      let remainingLength = 0;
      let lengthBytes = 0;
      let validLength = false;

      while (offset + 1 + lengthBytes < data.length && lengthBytes < 4) {
        const encodedByte = data[offset + 1 + lengthBytes];
        remainingLength += (encodedByte & 0x7f) * multiplier;
        lengthBytes += 1;
        if ((encodedByte & 0x80) === 0) {
          validLength = true;
          break;
        }
        multiplier *= 128;
      }

      if (!validLength) break;

      const bodyStart = offset + 1 + lengthBytes;
      const packetEnd = bodyStart + remainingLength;
      if (packetEnd > data.length) break;

      if (packetType === 2) {
        // CONNACK
        const returnCode = remainingLength >= 2 ? data[bodyStart + 1] : 1;
        if (returnCode === 0 && slot.ws && slot.ws.readyState === WebSocket.OPEN) {
          slot.reconnectAttempts = 0;
          try {
            slot.ws.send(buildSubscribePacket(slot.index + 1, this.topic));
          } catch {
            // Ignore
          }
        }
      } else if (packetType === 9) {
        // SUBACK
        slot.subscribed = true;
        if (!slot.pingTimer) {
          slot.pingTimer = setInterval(() => {
            if (slot.ws && slot.ws.readyState === WebSocket.OPEN) {
              try {
                slot.ws.send(PINGREQ_PACKET);
              } catch {
                // Ignore
              }
            }
          }, PING_INTERVAL_MS);
        }
        this.notifyConnectionState();
        if (!this.readyFired) {
          this.readyFired = true;
          this.preferredBrokerIndex = slot.index;
          this.handlers.onReady();
        }
      } else if (packetType === 3) {
        // PUBLISH
        if (bodyStart + 2 <= packetEnd) {
          const topicLen = (data[bodyStart] << 8) | data[bodyStart + 1];
          let payloadStart = bodyStart + 2 + topicLen;
          if (qos > 0) {
            payloadStart += 2; // Skip Packet Identifier
          }
          if (payloadStart <= packetEnd && packetEnd - payloadStart <= MAX_PAYLOAD_BYTES) {
            const payloadSlice = data.subarray(payloadStart, packetEnd);
            this.handlePublishPayload(slot.index, payloadSlice);
          }
        }
      }

      offset = packetEnd;
    }
  }

  private handlePublishPayload(brokerIndex: number, payloadSlice: Uint8Array): void {
    let parsed: unknown;
    try {
      const jsonText = textDecoder.decode(payloadSlice);
      parsed = JSON.parse(jsonText);
    } catch {
      return;
    }

    if (!isRelayEnvelope(parsed, this.roomCode)) return;
    this.preferredBrokerIndex = brokerIndex;
    this.handlers.onEnvelope(parsed);
  }

  private scheduleReconnect(slot: BrokerSlot): void {
    if (this.closed || slot.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) return;
    if (slot.reconnectTimer !== null) return;

    const delayMs = Math.min(1500 * Math.pow(2, slot.reconnectAttempts), 12000);
    slot.reconnectAttempts += 1;
    slot.reconnectTimer = setTimeout(() => {
      slot.reconnectTimer = null;
      this.connectSlot(slot);
    }, delayMs);
  }

  private cleanupSlot(slot: BrokerSlot, sendDisconnect: boolean): void {
    slot.subscribed = false;
    if (slot.pingTimer !== null) {
      clearInterval(slot.pingTimer);
      slot.pingTimer = null;
    }
    if (slot.reconnectTimer !== null) {
      clearTimeout(slot.reconnectTimer);
      slot.reconnectTimer = null;
    }
    if (slot.ws) {
      const ws = slot.ws;
      slot.ws = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (sendDisconnect && ws.readyState === WebSocket.OPEN) {
          ws.send(DISCONNECT_PACKET);
        }
        ws.close();
      } catch {
        // Ignore
      }
    }
  }

  private notifyConnectionState(): void {
    const nowConnected = this.isConnected();
    if (nowConnected !== this.lastReportedConnected) {
      this.lastReportedConnected = nowConnected;
      this.handlers.onStatusChange(nowConnected);
    }
  }
}
