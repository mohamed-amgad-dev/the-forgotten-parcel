import type Peer from 'peerjs';
import type { MediaConnection } from 'peerjs';

export interface VoiceEnableResult {
  ok: boolean;
  reason?: 'unavailable' | 'denied' | 'error';
}

const SPEAKING_CHECK_MS = 166; // ~6 Hz lightweight RMS check
const SPEAKING_ON_THRESHOLD = 0.032;
const SPEAKING_OFF_THRESHOLD = 0.018;
const SPEAKING_OFF_FRAMES = 2;
const REMOTE_AUDIO_VOLUME = 0.75;

/**
 * Strictly opt-in WebRTC voice chat helper for PeerJS MediaConnections.
 * Never requests microphone permissions until `enable()` is explicitly invoked.
 */
export class VoiceChatManager {
  private localStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private timeDomainBuffer: Uint8Array<ArrayBuffer> | null = null;
  private speakingTimer: ReturnType<typeof setInterval> | null = null;
  private quietFrameCount = 0;

  private calls = new Map<string, MediaConnection>();
  private remoteAudios = new Map<string, HTMLAudioElement>();

  private enabled = false;
  private muted = false;
  private speaking = false;
  private onSpeakingChange: ((speaking: boolean) => void) | null = null;

  constructor(onSpeakingChange?: (speaking: boolean) => void) {
    this.onSpeakingChange = onSpeakingChange ?? null;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public async enable(
    peer: Peer | null,
    remotePeerIds: readonly string[],
  ): Promise<VoiceEnableResult> {
    if (this.enabled) {
      return { ok: true };
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      return { ok: false, reason: 'unavailable' };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      this.localStream = stream;
      this.enabled = true;
      this.muted = false;
      this.quietFrameCount = 0;
      this.startSpeakingMonitor(stream);

      if (peer && !peer.destroyed) {
        for (const remotePeerId of remotePeerIds) {
          this.callPeer(peer, remotePeerId);
        }
      }

      return { ok: true };
    } catch (err) {
      const name =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name: unknown }).name)
          : '';
      const reason =
        name === 'NotAllowedError' || name === 'PermissionDeniedError'
          ? 'denied'
          : name === 'NotFoundError' || name === 'NotReadableError'
            ? 'unavailable'
            : 'error';
      this.disable();
      return { ok: false, reason };
    }
  }

  public callPeer(peer: Peer | null, remotePeerId: string): void {
    if (!this.enabled || !this.localStream || !peer || peer.destroyed) {
      return;
    }
    if (!remotePeerId || remotePeerId === peer.id) {
      return;
    }
    if (this.calls.has(remotePeerId)) {
      return;
    }

    try {
      const call = peer.call(remotePeerId, this.localStream);
      if (call) {
        this.attachCall(remotePeerId, call);
      }
    } catch {
      // Ignore transient call failures; peer may still be opening
    }
  }

  public handleIncomingCall(call: MediaConnection): void {
    const remotePeerId = call.peer;
    if (!remotePeerId) return;

    try {
      if (this.enabled && this.localStream) {
        call.answer(this.localStream);
      } else {
        // Answer receive-only so mic-off players can still hear teammates
        call.answer();
      }
      this.attachCall(remotePeerId, call);
    } catch {
      // Ignore failed incoming call setup
    }
  }

  public removePeer(remotePeerId: string): void {
    const existingCall = this.calls.get(remotePeerId);
    if (existingCall) {
      try {
        existingCall.close();
      } catch {
        // Ignore close errors
      }
      this.calls.delete(remotePeerId);
    }
    this.cleanupRemoteAudio(remotePeerId);
  }

  public toggleMute(): boolean {
    if (!this.enabled || !this.localStream) {
      return false;
    }
    this.muted = !this.muted;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = !this.muted;
    }
    if (this.muted) {
      this.setSpeaking(false);
    }
    return this.muted;
  }

  public disable(): void {
    this.enabled = false;
    this.muted = false;
    this.quietFrameCount = 0;
    this.setSpeaking(false);

    if (this.speakingTimer !== null) {
      clearInterval(this.speakingTimer);
      this.speakingTimer = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      this.analyser = null;
      this.timeDomainBuffer = null;
      ctx.close().catch(() => {});
    }

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }

    for (const [, call] of this.calls) {
      try {
        call.close();
      } catch {
        // Ignore
      }
    }
    this.calls.clear();

    for (const peerId of Array.from(this.remoteAudios.keys())) {
      this.cleanupRemoteAudio(peerId);
    }
  }

  public dispose(): void {
    this.disable();
    this.onSpeakingChange = null;
  }

  private attachCall(remotePeerId: string, call: MediaConnection): void {
    const prev = this.calls.get(remotePeerId);
    if (prev && prev !== call) {
      try {
        prev.close();
      } catch {
        // Ignore
      }
    }
    this.calls.set(remotePeerId, call);

    call.on('stream', (remoteStream) => {
      this.attachRemoteAudio(remotePeerId, remoteStream);
    });

    call.on('close', () => {
      if (this.calls.get(remotePeerId) === call) {
        this.calls.delete(remotePeerId);
      }
      this.cleanupRemoteAudio(remotePeerId);
    });

    call.on('error', () => {
      if (this.calls.get(remotePeerId) === call) {
        this.calls.delete(remotePeerId);
      }
      this.cleanupRemoteAudio(remotePeerId);
    });
  }

  private attachRemoteAudio(remotePeerId: string, stream: MediaStream): void {
    if (typeof Audio === 'undefined') return;
    this.cleanupRemoteAudio(remotePeerId);

    const audio = new Audio();
    audio.autoplay = true;
    audio.volume = REMOTE_AUDIO_VOLUME;
    audio.srcObject = stream;
    audio.play().catch(() => {
      // Browser autoplay policy may defer until next gesture
    });

    this.remoteAudios.set(remotePeerId, audio);
  }

  private cleanupRemoteAudio(remotePeerId: string): void {
    const audio = this.remoteAudios.get(remotePeerId);
    if (!audio) return;
    try {
      audio.pause();
      audio.srcObject = null;
    } catch {
      // Ignore
    }
    this.remoteAudios.delete(remotePeerId);
  }

  private startSpeakingMonitor(stream: MediaStream): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.5;
      source.connect(analyser);

      this.audioContext = ctx;
      this.analyser = analyser;
      this.timeDomainBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));

      this.speakingTimer = setInterval(() => {
        if (!this.enabled || this.muted || !this.analyser || !this.timeDomainBuffer) {
          this.setSpeaking(false);
          return;
        }
        this.analyser.getByteTimeDomainData(this.timeDomainBuffer);
        let sumSq = 0;
        const buf = this.timeDomainBuffer;
        for (let i = 0; i < buf.length; i++) {
          const normalized = (buf[i] - 128) / 128;
          sumSq += normalized * normalized;
        }
        const rms = Math.sqrt(sumSq / buf.length);

        if (rms >= SPEAKING_ON_THRESHOLD) {
          this.quietFrameCount = 0;
          this.setSpeaking(true);
        } else if (rms < SPEAKING_OFF_THRESHOLD) {
          this.quietFrameCount += 1;
          if (this.quietFrameCount >= SPEAKING_OFF_FRAMES) {
            this.setSpeaking(false);
          }
        }
      }, SPEAKING_CHECK_MS);
    } catch {
      // AudioContext unavailable; voice still transmits without speaking indicator
    }
  }

  private setSpeaking(next: boolean): void {
    if (this.speaking === next) return;
    this.speaking = next;
    this.onSpeakingChange?.(next);
  }
}
