import * as THREE from 'three';
import type { PlayerZone, SurfaceType } from '../types/game';

export interface SpatialAudioAnchors {
  fountain: THREE.Vector3;
  lamps: THREE.Vector3[];
  cafe: THREE.Vector3;
  radio: THREE.Vector3;
  studyWindow: THREE.Vector3;
  deskWatch: THREE.Vector3;
}

export type UiAudioKind =
  | 'paper'
  | 'card'
  | 'lock_tick'
  | 'unlock'
  | 'error'
  | 'flashlight'
  | 'tape_peel'
  | 'door';

const DTMF_TABLE: Record<string, [number, number]> = {
  '1': [697, 1209],
  '2': [697, 1336],
  '3': [697, 1477],
  '4': [770, 1209],
  '5': [770, 1336],
  '6': [770, 1477],
  '7': [852, 1209],
  '8': [852, 1336],
  '9': [852, 1477],
  '*': [941, 1209],
  '0': [941, 1336],
  '#': [941, 1477],
};

const STATION_947 = 94.7;
const STATION_1033 = 103.3;
const GAIN_FLOOR = 0.0001;
const DEFAULT_TC = 0.015;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function smoothParam(
  param: AudioParam,
  target: number,
  now: number,
  timeConstant = DEFAULT_TC
): void {
  const safeTarget = Number.isFinite(target) ? target : GAIN_FLOOR;
  const safeTc = Math.max(DEFAULT_TC, timeConstant);
  param.setTargetAtTime(safeTarget, now, safeTc);
}

function setPannerPosition(
  panner: PannerNode,
  pos: THREE.Vector3,
  now: number,
  timeConstant = 0.025
): void {
  if (panner.positionX && panner.positionY && panner.positionZ) {
    smoothParam(panner.positionX, pos.x, now, timeConstant);
    smoothParam(panner.positionY, pos.y, now, timeConstant);
    smoothParam(panner.positionZ, pos.z, now, timeConstant);
  } else if (typeof panner.setPosition === 'function') {
    panner.setPosition(pos.x, pos.y, pos.z);
  }
}

function createWhiteNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

function createPinkNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.085;
      b6 = white * 0.115926;
      data[i] = clamp(pink, -0.95, 0.95);
    }

    // Seamless crossfade at loop boundary to prevent loop seam clicks
    const fadeSamples = Math.min(2048, Math.floor(length * 0.05));
    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      const endIdx = length - fadeSamples + i;
      data[endIdx] = data[endIdx] * (1 - t) + data[i] * t;
    }
  }
  return buffer;
}

function createReverbIR(
  ctx: AudioContext,
  durationSec: number,
  decay: number
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const earlyEnd = Math.min(length, Math.floor(sampleRate * 0.035));

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const progress = i / length;
      const env = Math.pow(1 - progress, decay);
      const raw = (Math.random() * 2 - 1) * env;
      // Gentle high-frequency air absorption over tail
      const alpha = 0.22 + 0.58 * (1 - progress);
      lp = lp + alpha * (raw - lp);
      const earlyBoost = i < earlyEnd ? 1.15 : 0.85;
      data[i] = lp * earlyBoost * 0.45;
    }
  }
  return buffer;
}

function createWarmTubeCurve(drive = 2.6): Float32Array<ArrayBuffer> {
  const samples = 512;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const norm = Math.tanh(drive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Slight asymmetric even-harmonic warmth of vintage radio tubes
    curve[i] = Math.tanh(x * drive + 0.08 * x * x) / norm;
  }
  return curve;
}

function createSodiumBallastWave(ctx: AudioContext): PeriodicWave {
  // Fundamental 120 Hz + decreasing harmonics 240 (2), 360 (3), 600 (5)
  const real = new Float32Array([0, 0, 0, 0, 0, 0, 0]);
  const imag = new Float32Array([0, 1.0, 0.52, 0.34, 0.08, 0.24, 0.05]);
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

function createFridgeHumWave(ctx: AudioContext): PeriodicWave {
  const real = new Float32Array([0, 0, 0, 0, 0]);
  const imag = new Float32Array([0, 1.0, 0.35, 0.16, 0.06]);
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

export class AudioDirector {
  private ctx: AudioContext | null = null;
  private unlocked = false;
  private disposed = false;

  // User / gameplay state
  private masterVolume = 0.85;
  private currentZone: PlayerZone = 'exterior';
  private nearStudyWindow = false;
  private tensionLevel = 0;
  private radioOverlayActive = false;
  private radioFrequency = 91.2;

  // Twist silence & watch state
  private twistSilenceActive = false;
  private twistSilenceRemaining = 0;
  private watchTickingActive = false;
  private watchTickTimer = 0;
  private watchTickParity = false;

  // Scheduler timers (zero allocation in update)
  private nextDripTimer = 0.6;
  private lampSortTimer = 0;
  private radio947DtmfTimer = 1.4;
  private radio947PipTimer = 6.5;
  private radio1033CadenceTimer = 0.8;
  private stepParity = false;

  // Listener & spatial anchors (pre-allocated)
  private readonly listenerPos = new THREE.Vector3(0, 1.65, 8);
  private readonly listenerForward = new THREE.Vector3(0, 0, -1);
  private readonly listenerUp = new THREE.Vector3(0, 1, 0);

  private readonly anchors: SpatialAudioAnchors = {
    fountain: new THREE.Vector3(0, 0.9, 0),
    lamps: [
      new THREE.Vector3(-6, 4.4, 6),
      new THREE.Vector3(6, 4.4, 6),
      new THREE.Vector3(-6, 4.4, -6),
      new THREE.Vector3(6, 4.4, -6),
    ],
    cafe: new THREE.Vector3(-12, 1.5, -4),
    radio: new THREE.Vector3(1.8, 4.5, -12.2),
    studyWindow: new THREE.Vector3(-2.0, 4.9, -8.5),
    deskWatch: new THREE.Vector3(-2.1, 4.45, -9.1),
  };
  private readonly gutterPos = new THREE.Vector3(-2.2, 4.6, -8.2);

  // Reusable noise & IR buffers
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private exteriorIR: AudioBuffer | null = null;
  private interiorIR: AudioBuffer | null = null;
  private currentIrIsExterior = true;
  private irSwapTimeout: ReturnType<typeof setTimeout> | null = null;

  // Master & buses
  private masterGain: GainNode | null = null;
  private masterCompressor: DynamicsCompressorNode | null = null;
  private silenceGateGain: GainNode | null = null;
  private exteriorBus: GainNode | null = null;
  private exteriorOcclusionFilter: BiquadFilterNode | null = null;
  private interiorBus: GainNode | null = null;
  private tensionBus: GainNode | null = null;
  private watchBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private uiBus: GainNode | null = null;

  // Shared single ConvolverNode send bus
  private reverbSendGain: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbReturnGain: GainNode | null = null;

  // 7 Heroic HRTF PannerNodes (strictly <= 8)
  private fountainPanner: PannerNode | null = null;
  private gutterPanner: PannerNode | null = null;
  private lampPanner0: PannerNode | null = null;
  private lampPanner1: PannerNode | null = null;
  private cafePanner: PannerNode | null = null;
  private radioPanner: PannerNode | null = null;
  private deskWatchPanner: PannerNode | null = null;

  // Engine 1: Wet street bed
  private streetBedSource: AudioBufferSourceNode | null = null;

  // Engine 3: Sodium lamps & café fridge
  private lampOsc0: OscillatorNode | null = null;
  private lampOsc1: OscillatorNode | null = null;
  private cafeHumOsc: OscillatorNode | null = null;
  private cafeRattleSource: AudioBufferSourceNode | null = null;
  private cafeLfoOsc: OscillatorNode | null = null;

  // Engine 4: Analog Retro Radio
  private radioFilterInput: GainNode | null = null;
  private radioSpatialGain: GainNode | null = null;
  private radioOverlayGain: GainNode | null = null;
  private radioStaticSource: AudioBufferSourceNode | null = null;
  private radioStaticGain: GainNode | null = null;
  private radioHeterodyneOsc: OscillatorNode | null = null;
  private radioHeterodyneGain: GainNode | null = null;

  // Station 94.7 procedural formant & optional opus
  private radio947Gain: GainNode | null = null;
  private radio947VoiceOsc: OscillatorNode | null = null;
  private radio947VoiceGain: GainNode | null = null;
  private radio947Lfo: OscillatorNode | null = null;
  private radio947OpusLoaded = false;
  private radio947OpusSource: AudioBufferSourceNode | null = null;
  private radioClipsProbed = false;

  // Station 103.3 cassette hiss + muffled voice cadence & optional opus
  private radio1033Gain: GainNode | null = null;
  private radio1033HissSource: AudioBufferSourceNode | null = null;
  private radio1033VoiceOsc: OscillatorNode | null = null;
  private radio1033VoiceEnvGain: GainNode | null = null;
  private radio1033FormantFilter: BiquadFilterNode | null = null;
  private radio1033OpusLoaded = false;
  private radio1033OpusSource: AudioBufferSourceNode | null = null;

  // Engine 5: Sub-bass tension drone
  private tensionOscA: OscillatorNode | null = null;
  private tensionOscB: OscillatorNode | null = null;
  private tensionOscWarm: OscillatorNode | null = null;
  private tensionFilter: BiquadFilterNode | null = null;
  private tensionGain: GainNode | null = null;

  public async unlock(): Promise<void> {
    if (typeof window === 'undefined') return;

    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtxCtor) return;

    try {
      if (!this.ctx || this.disposed) {
        this.disposed = false;
        this.ctx = new AudioCtxCtor();
        this.buildGraph(this.ctx);
      }

      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }

      if (this.ctx.state === 'running') {
        this.unlocked = true;
        this.applyAllState();
        if (!this.radioClipsProbed) {
          this.radioClipsProbed = true;
          void this.probeOptionalRadioClips();
        }
      }
    } catch {
      // Graceful no-op if browser blocks autoplay or audio hardware is absent
    }
  }

  public isUnlocked(): boolean {
    return this.unlocked && this.ctx !== null && this.ctx.state === 'running';
  }

  public setMasterVolume(volume: number): void {
    this.masterVolume = clamp(volume, 0, 1);
    if (!this.ctx || !this.masterGain) return;
    const target = Math.max(GAIN_FLOOR, this.masterVolume);
    smoothParam(this.masterGain.gain, target, this.ctx.currentTime, 0.025);
  }

  public setListenerPose(
    position: THREE.Vector3,
    forward: THREE.Vector3,
    up: THREE.Vector3
  ): void {
    this.listenerPos.copy(position);
    if (forward.lengthSq() > 1e-6) {
      this.listenerForward.copy(forward).normalize();
    }
    if (up.lengthSq() > 1e-6) {
      this.listenerUp.copy(up).normalize();
    }

    if (!this.ctx || this.ctx.state !== 'running') return;
    const listener = this.ctx.listener;
    const now = this.ctx.currentTime;

    if (listener.positionX && listener.forwardX && listener.upX) {
      smoothParam(listener.positionX, this.listenerPos.x, now, 0.015);
      smoothParam(listener.positionY, this.listenerPos.y, now, 0.015);
      smoothParam(listener.positionZ, this.listenerPos.z, now, 0.015);
      smoothParam(listener.forwardX, this.listenerForward.x, now, 0.015);
      smoothParam(listener.forwardY, this.listenerForward.y, now, 0.015);
      smoothParam(listener.forwardZ, this.listenerForward.z, now, 0.015);
      smoothParam(listener.upX, this.listenerUp.x, now, 0.015);
      smoothParam(listener.upY, this.listenerUp.y, now, 0.015);
      smoothParam(listener.upZ, this.listenerUp.z, now, 0.015);
    } else {
      if (typeof listener.setPosition === 'function') {
        listener.setPosition(this.listenerPos.x, this.listenerPos.y, this.listenerPos.z);
      }
      if (typeof listener.setOrientation === 'function') {
        listener.setOrientation(
          this.listenerForward.x,
          this.listenerForward.y,
          this.listenerForward.z,
          this.listenerUp.x,
          this.listenerUp.y,
          this.listenerUp.z
        );
      }
    }
  }

  public setSpatialAnchors(anchors: SpatialAudioAnchors): void {
    this.anchors.fountain.copy(anchors.fountain);
    this.anchors.cafe.copy(anchors.cafe);
    this.anchors.radio.copy(anchors.radio);
    this.anchors.studyWindow.copy(anchors.studyWindow);
    this.anchors.deskWatch.copy(anchors.deskWatch);
    this.anchors.lamps = anchors.lamps.map((lamp) => lamp.clone());

    // Position the rain gutter just outside the study window eaves
    this.gutterPos.set(
      anchors.studyWindow.x - 0.35,
      anchors.studyWindow.y + 0.25,
      anchors.studyWindow.z + 0.4
    );

    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.fountainPanner) setPannerPosition(this.fountainPanner, this.anchors.fountain, now);
    if (this.gutterPanner) setPannerPosition(this.gutterPanner, this.gutterPos, now);
    if (this.cafePanner) setPannerPosition(this.cafePanner, this.anchors.cafe, now);
    if (this.radioPanner) setPannerPosition(this.radioPanner, this.anchors.radio, now);
    if (this.deskWatchPanner) setPannerPosition(this.deskWatchPanner, this.anchors.deskWatch, now);

    this.updateNearestLamps(now);
  }

  public setZone(zone: PlayerZone, nearStudyWindow = false): void {
    const zoneChanged = this.currentZone !== zone || this.nearStudyWindow !== nearStudyWindow;
    this.currentZone = zone;
    this.nearStudyWindow = nearStudyWindow;

    // Allow clean recovery if world resets back to exterior after an epilogue
    if (
      zone === 'exterior' &&
      this.twistSilenceActive &&
      this.twistSilenceRemaining <= 0 &&
      !this.watchTickingActive
    ) {
      this.twistSilenceActive = false;
      if (this.ctx && this.silenceGateGain && this.reverbSendGain) {
        const now = this.ctx.currentTime;
        smoothParam(this.silenceGateGain.gain, 1.0, now, 0.25);
        smoothParam(this.reverbSendGain.gain, 0.26, now, 0.25);
      }
    }

    if (!this.ctx || !zoneChanged) return;
    this.applyZoneAcoustics(this.ctx.currentTime);
  }

  public setTension(level: number): void {
    this.tensionLevel = clamp(level, 0, 1);
    if (!this.ctx || !this.tensionGain || !this.tensionFilter) return;
    const now = this.ctx.currentTime;
    // Quadratic curve keeps early acts hushed and atmospheric, never jump-scary
    const targetGain = Math.max(GAIN_FLOOR, this.tensionLevel * this.tensionLevel * 0.11);
    const targetCutoff = 140 + this.tensionLevel * 100;
    smoothParam(this.tensionGain.gain, targetGain, now, 0.4);
    smoothParam(this.tensionFilter.frequency, targetCutoff, now, 0.4);
  }

  public triggerFootstep(surface: SurfaceType, speedRatio = 1): void {
    if (!this.isUnlocked() || !this.ctx || !this.sfxBus || !this.whiteNoiseBuffer) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const speed = clamp(speedRatio, 0.35, 1.35);
    const pitchJitter = (0.94 + Math.random() * 0.12) * (this.stepParity ? 1.025 : 0.975);
    const gainJitter = (0.88 + Math.random() * 0.22) * (0.65 + 0.35 * speed);
    const stereoOffset = this.stepParity ? 0.08 : -0.08;
    this.stepParity = !this.stepParity;

    // Output panner for subtle left/right foot grounding
    const footOut = ctx.createStereoPanner();
    footOut.pan.setValueAtTime(stereoOffset, now);
    footOut.connect(this.sfxBus);

    // Subtle reverb send for footsteps (stronger in stone hall & exterior)
    if (this.reverbSendGain && !this.twistSilenceActive) {
      const revSend = ctx.createGain();
      const sendAmt =
        surface === 'stone_hall' ? 0.28 : surface === 'wood_stairs' ? 0.18 : 0.12;
      revSend.gain.setValueAtTime(sendAmt, now);
      footOut.connect(revSend);
      revSend.connect(this.reverbSendGain);
    }

    // --- Stage 1: Heel impact (t = 0) ---
    const heelNoise = ctx.createBufferSource();
    heelNoise.buffer = this.whiteNoiseBuffer;
    const noiseOffset = Math.random() * Math.max(0.1, this.whiteNoiseBuffer.duration - 0.3);

    const heelFilter = ctx.createBiquadFilter();
    heelFilter.type = 'lowpass';
    const heelCutoff =
      surface === 'stone_hall'
        ? 340
        : surface === 'wood_stairs'
          ? 290
          : surface === 'apartment_floor'
            ? 175
            : 240;
    heelFilter.frequency.setValueAtTime(heelCutoff * pitchJitter, now);

    const heelGain = ctx.createGain();
    const heelPeak =
      (surface === 'apartment_floor' ? 0.11 : surface === 'puddle' ? 0.16 : 0.19) * gainJitter;
    heelGain.gain.setValueAtTime(GAIN_FLOOR, now);
    heelGain.gain.linearRampToValueAtTime(heelPeak, now + 0.005);
    heelGain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.045);

    heelNoise.connect(heelFilter);
    heelFilter.connect(heelGain);
    heelGain.connect(footOut);
    heelNoise.start(now, noiseOffset, 0.06);

    // Low sine thump (90 -> 45 Hz)
    const thumpOsc = ctx.createOscillator();
    thumpOsc.type = 'sine';
    const thumpStart = surface === 'wood_stairs' ? 105 : 90;
    const thumpEnd = surface === 'wood_stairs' ? 54 : 45;
    thumpOsc.frequency.setValueAtTime(thumpStart * pitchJitter, now);
    thumpOsc.frequency.exponentialRampToValueAtTime(thumpEnd * pitchJitter, now + 0.042);

    const thumpGain = ctx.createGain();
    const thumpPeak = (surface === 'apartment_floor' ? 0.1 : 0.17) * gainJitter;
    thumpGain.gain.setValueAtTime(GAIN_FLOOR, now);
    thumpGain.gain.linearRampToValueAtTime(thumpPeak, now + 0.004);
    thumpGain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.05);

    thumpOsc.connect(thumpGain);
    thumpGain.connect(footOut);
    thumpOsc.start(now);
    thumpOsc.stop(now + 0.06);

    // --- Stage 2: Toe / Surface texture (t + 45 ms) ---
    const toeTime = now + 0.045;
    const toeNoise = ctx.createBufferSource();
    toeNoise.buffer = this.whiteNoiseBuffer;
    const toeOffset = Math.random() * Math.max(0.1, this.whiteNoiseBuffer.duration - 0.3);

    const toeFilter = ctx.createBiquadFilter();
    toeFilter.type = 'bandpass';

    const toeGain = ctx.createGain();
    toeGain.gain.setValueAtTime(GAIN_FLOOR, toeTime);

    let toeDur = 0.085;
    let toePeak = 0.12 * gainJitter;

    switch (surface) {
      case 'wet_asphalt': {
        toeFilter.frequency.setValueAtTime((2200 + Math.random() * 1400) * pitchJitter, toeTime);
        toeFilter.Q.setValueAtTime(2.0, toeTime);
        toeDur = 0.095;
        toePeak = 0.13 * gainJitter;
        break;
      }
      case 'puddle': {
        toeFilter.frequency.setValueAtTime((1600 + Math.random() * 1300) * pitchJitter, toeTime);
        toeFilter.Q.setValueAtTime(1.4, toeTime);
        toeDur = 0.14;
        toePeak = 0.19 * gainJitter;

        // 2-3 rapid Minnaert bubble pops on puddle splash
        const bubbleCount = Math.random() < 0.55 ? 2 : 3;
        for (let i = 0; i < bubbleCount; i++) {
          const bTime = toeTime + 0.015 + i * (0.022 + Math.random() * 0.02);
          const f0 = 1150 + Math.random() * 2100;
          const bDur = 0.018 + Math.random() * 0.018;
          this.scheduleMinnaertBubble(footOut, bTime, f0, bDur, 0.055 * gainJitter);
        }
        break;
      }
      case 'stone_hall': {
        toeFilter.frequency.setValueAtTime((1050 + Math.random() * 550) * pitchJitter, toeTime);
        toeFilter.Q.setValueAtTime(3.2, toeTime);
        toeDur = 0.05;
        toePeak = 0.14 * gainJitter;
        break;
      }
      case 'wood_stairs': {
        toeFilter.frequency.setValueAtTime((310 + Math.random() * 210) * pitchJitter, toeTime);
        toeFilter.Q.setValueAtTime(3.8, toeTime);
        toeDur = 0.08;
        toePeak = 0.15 * gainJitter;

        // ~35% organic wooden stair creak
        if (Math.random() < 0.35) {
          this.scheduleWoodCreak(footOut, toeTime + 0.01, 0.075 * gainJitter);
        }
        break;
      }
      case 'apartment_floor': {
        toeFilter.frequency.setValueAtTime((520 + Math.random() * 260) * pitchJitter, toeTime);
        toeFilter.Q.setValueAtTime(1.6, toeTime);
        toeDur = 0.065;
        toePeak = 0.07 * gainJitter;
        break;
      }
    }

    toeGain.gain.linearRampToValueAtTime(toePeak, toeTime + 0.008);
    toeGain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, toeTime + toeDur);

    toeNoise.connect(toeFilter);
    toeFilter.connect(toeGain);
    toeGain.connect(footOut);
    toeNoise.start(toeTime, toeOffset, toeDur + 0.02);
  }

  public playUiClick(kind: UiAudioKind = 'card'): void {
    if (!this.isUnlocked() || !this.ctx || !this.uiBus || !this.whiteNoiseBuffer) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const out = this.uiBus;

    switch (kind) {
      case 'paper': {
        // Two-stage soft dry paper rustle
        this.playNoiseBurst(out, now, 2200, 1.4, 0.045, 0.09);
        this.playNoiseBurst(out, now + 0.032, 3100, 1.8, 0.055, 0.065);
        break;
      }
      case 'card': {
        // Crisp card snap + subtle woody knock
        this.playNoiseBurst(out, now, 2500, 2.2, 0.024, 0.09);
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(130, now + 0.028);
        g.gain.setValueAtTime(GAIN_FLOOR, now);
        g.gain.linearRampToValueAtTime(0.08, now + 0.003);
        g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.032);
        osc.connect(g);
        g.connect(out);
        osc.start(now);
        osc.stop(now + 0.04);
        break;
      }
      case 'lock_tick': {
        // Crisp mechanical keypad / dial detent
        this.playNoiseBurst(out, now, 3400, 3.0, 0.014, 0.11);
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1850 + Math.random() * 140, now);
        osc.frequency.exponentialRampToValueAtTime(1150, now + 0.018);
        g.gain.setValueAtTime(GAIN_FLOOR, now);
        g.gain.linearRampToValueAtTime(0.06, now + 0.002);
        g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.02);
        osc.connect(g);
        g.connect(out);
        osc.start(now);
        osc.stop(now + 0.026);
        break;
      }
      case 'unlock': {
        // Heavy mechanical bolt clunk + spring release
        const thud = ctx.createOscillator();
        const thudG = ctx.createGain();
        thud.type = 'triangle';
        thud.frequency.setValueAtTime(145, now);
        thud.frequency.exponentialRampToValueAtTime(52, now + 0.068);
        thudG.gain.setValueAtTime(GAIN_FLOOR, now);
        thudG.gain.linearRampToValueAtTime(0.18, now + 0.004);
        thudG.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.075);
        thud.connect(thudG);
        thudG.connect(out);
        thud.start(now);
        thud.stop(now + 0.085);

        this.playNoiseBurst(out, now + 0.025, 1750, 2.8, 0.085, 0.11);

        const chime = ctx.createOscillator();
        const chimeG = ctx.createGain();
        chime.type = 'sine';
        chime.frequency.setValueAtTime(540, now + 0.045);
        chime.frequency.exponentialRampToValueAtTime(660, now + 0.11);
        chimeG.gain.setValueAtTime(GAIN_FLOOR, now + 0.045);
        chimeG.gain.linearRampToValueAtTime(0.065, now + 0.055);
        chimeG.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.19);
        chime.connect(chimeG);
        chimeG.connect(out);
        chime.start(now + 0.045);
        chime.stop(now + 0.21);
        break;
      }
      case 'error': {
        // Soft investigative muted double-thud (never a harsh buzzer)
        for (let i = 0; i < 2; i++) {
          const t = now + i * 0.075;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(i === 0 ? 155 : 122, t);
          osc.frequency.exponentialRampToValueAtTime(i === 0 ? 105 : 82, t + 0.06);
          g.gain.setValueAtTime(GAIN_FLOOR, t);
          g.gain.linearRampToValueAtTime(0.1, t + 0.006);
          g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, t + 0.068);
          osc.connect(g);
          g.connect(out);
          osc.start(t);
          osc.stop(t + 0.075);
        }
        break;
      }
      case 'flashlight': {
        // Dual micro-transient tactile switch click
        this.playNoiseBurst(out, now, 3200, 3.2, 0.012, 0.11);
        this.playNoiseBurst(out, now + 0.018, 4300, 3.8, 0.015, 0.085);
        break;
      }
      case 'tape_peel': {
        // Packing tape peeling off damp cardboard
        const src = ctx.createBufferSource();
        src.buffer = this.whiteNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(3.6, now);
        bp.frequency.setValueAtTime(980, now);
        bp.frequency.exponentialRampToValueAtTime(2750, now + 0.16);
        bp.frequency.exponentialRampToValueAtTime(1450, now + 0.28);

        const g = ctx.createGain();
        g.gain.setValueAtTime(GAIN_FLOOR, now);
        g.gain.linearRampToValueAtTime(0.13, now + 0.035);
        g.gain.linearRampToValueAtTime(0.09, now + 0.19);
        g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.3);

        src.connect(bp);
        bp.connect(g);
        g.connect(out);
        src.start(now, Math.random() * 0.8, 0.32);
        break;
      }
      case 'door': {
        // Warm wooden door latch + creak
        this.playNoiseBurst(out, now, 720, 2.2, 0.045, 0.11);
        this.scheduleWoodCreak(out, now + 0.035, 0.11, 0.32, 420, 610);
        break;
      }
    }
  }

  public playPingChime(position?: THREE.Vector3): void {
    if (!this.isUnlocked() || !this.ctx || !this.uiBus || this.twistSilenceActive) {
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;

    let pan = 0;
    let distAtten = 1.0;
    if (position) {
      const dx = position.x - this.listenerPos.x;
      const dy = position.y - this.listenerPos.y;
      const dz = position.z - this.listenerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      distAtten = clamp(1.0 / (1.0 + dist * 0.085), 0.28, 1.0);

      // Compute horizontal right vector = cross(listenerForward, listenerUp)
      const rx =
        this.listenerForward.y * this.listenerUp.z -
        this.listenerForward.z * this.listenerUp.y;
      const rz =
        this.listenerForward.x * this.listenerUp.y -
        this.listenerForward.y * this.listenerUp.x;
      const horizDist = Math.hypot(dx, dz);
      if (horizDist > 0.25) {
        pan = clamp((dx * rx + dz * rz) / horizDist, -0.75, 0.75);
      }
    }

    const stereo = ctx.createStereoPanner();
    stereo.pan.setValueAtTime(pan, now);
    stereo.connect(this.uiBus);

    // Gentle warm two-note nocturnal courier chime
    const notes = [587.33, 880.0];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.075;
      const dur = i === 0 ? 0.16 : 0.28;
      const peak = (i === 0 ? 0.036 : 0.044) * distAtten;

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(GAIN_FLOOR, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, start + dur);

      osc.connect(gain);
      gain.connect(stereo);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
  }

  public setRadioOverlayActive(active: boolean): void {
    this.radioOverlayActive = active;
    if (!this.ctx) return;
    this.applyRadioRouting(this.ctx.currentTime);
  }

  public setRadioFrequency(freq: number): void {
    this.radioFrequency = clamp(freq, 88.0, 108.0);
    if (!this.ctx) return;
    this.applyRadioTuning(this.ctx.currentTime);
  }

  public triggerDtmfSequence(digits: string): void {
    if (!this.isUnlocked() || !this.ctx || !this.radioFilterInput) return;

    const ctx = this.ctx;
    const baseTime = ctx.currentTime + 0.02;
    const toneDur = 0.14;
    const gapDur = 0.11;
    let idx = 0;

    for (let i = 0; i < digits.length; i++) {
      const pair = DTMF_TABLE[digits[i]];
      if (!pair) continue;

      const t = baseTime + idx * (toneDur + gapDur);
      const oscLow = ctx.createOscillator();
      const oscHigh = ctx.createOscillator();
      oscLow.type = 'sine';
      oscHigh.type = 'sine';
      oscLow.frequency.setValueAtTime(pair[0], t);
      oscHigh.frequency.setValueAtTime(pair[1], t);

      const g = ctx.createGain();
      g.gain.setValueAtTime(GAIN_FLOOR, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.008);
      g.gain.setValueAtTime(0.11, t + toneDur - 0.012);
      g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, t + toneDur);

      oscLow.connect(g);
      oscHigh.connect(g);
      g.connect(this.radioFilterInput);

      oscLow.start(t);
      oscHigh.start(t);
      oscLow.stop(t + toneDur + 0.015);
      oscHigh.stop(t + toneDur + 0.015);
      idx++;
    }
  }

  public triggerTwistSilence(durationSec = 2.5): void {
    this.twistSilenceActive = true;
    this.twistSilenceRemaining = Math.max(0.5, durationSec);

    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.silenceGateGain) {
      smoothParam(this.silenceGateGain.gain, GAIN_FLOOR, now, 0.22);
    }
    if (this.reverbSendGain) {
      smoothParam(this.reverbSendGain.gain, GAIN_FLOOR, now, 0.22);
    }
  }

  public startWatchTicking(active: boolean): void {
    this.watchTickingActive = active;
    if (active) {
      // First tick lands gently ~0.35s after parcel opens
      this.watchTickTimer = 0.35;
      this.watchTickParity = false;
    }
    if (!this.ctx || !this.watchBus) return;
    const now = this.ctx.currentTime;
    smoothParam(this.watchBus.gain, active ? 0.65 : GAIN_FLOOR, now, 0.08);
  }

  public update(dt: number): void {
    if (!this.isUnlocked() || !this.ctx || this.disposed) return;

    const clampedDt = clamp(dt, 0, 0.1);
    const now = this.ctx.currentTime;

    // Track twist silence countdown
    if (this.twistSilenceActive && this.twistSilenceRemaining > 0) {
      this.twistSilenceRemaining = Math.max(0, this.twistSilenceRemaining - clampedDt);
    }

    // 1. Update nearest 2 sodium streetlamps (every ~0.22s, zero allocations)
    this.lampSortTimer -= clampedDt;
    if (this.lampSortTimer <= 0) {
      this.lampSortTimer = 0.22;
      this.updateNearestLamps(now);
    }

    // 2. Post-rain Minnaert raindrops (suppressed during twist silence)
    if (!this.twistSilenceActive) {
      this.nextDripTimer -= clampedDt;
      if (this.nextDripTimer <= 0) {
        this.spawnPostRainDrip(now);
        // Occasional natural double-drip from eaves/fountain lip
        this.nextDripTimer =
          Math.random() < 0.22
            ? 0.09 + Math.random() * 0.14
            : 0.36 + Math.random() * 1.35;
      }
    }

    // 3. Radio station periodic signals (DTMF 1-4-1-1 & time pips on 94.7, voice cadence on 103.3)
    if (!this.twistSilenceActive) {
      this.updateRadioStations(clampedDt, now);
    }

    // 4. Intimate 1 Hz mechanical wristwatch escapement tick
    if (this.watchTickingActive) {
      this.watchTickTimer -= clampedDt;
      if (this.watchTickTimer <= 0) {
        this.watchTickTimer += 1.0;
        this.triggerWatchTick(now, this.watchTickParity);
        this.watchTickParity = !this.watchTickParity;
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.unlocked = false;
    this.watchTickingActive = false;

    if (this.irSwapTimeout !== null) {
      clearTimeout(this.irSwapTimeout);
      this.irSwapTimeout = null;
    }

    const stopSafe = (node: AudioScheduledSourceNode | null): void => {
      if (!node) return;
      try {
        node.stop();
        node.disconnect();
      } catch {
        // Already stopped
      }
    };

    stopSafe(this.streetBedSource);
    stopSafe(this.lampOsc0);
    stopSafe(this.lampOsc1);
    stopSafe(this.cafeHumOsc);
    stopSafe(this.cafeRattleSource);
    stopSafe(this.cafeLfoOsc);
    stopSafe(this.radioStaticSource);
    stopSafe(this.radioHeterodyneOsc);
    stopSafe(this.radio947VoiceOsc);
    stopSafe(this.radio947Lfo);
    stopSafe(this.radio947OpusSource);
    stopSafe(this.radio1033HissSource);
    stopSafe(this.radio1033VoiceOsc);
    stopSafe(this.radio1033OpusSource);
    stopSafe(this.tensionOscA);
    stopSafe(this.tensionOscB);
    stopSafe(this.tensionOscWarm);

    if (this.ctx) {
      const closing = this.ctx;
      this.ctx = null;
      closing.close().catch(() => {
        // Ignore close errors on teardown
      });
    }

    this.masterGain = null;
    this.masterCompressor = null;
    this.silenceGateGain = null;
    this.exteriorBus = null;
    this.exteriorOcclusionFilter = null;
    this.interiorBus = null;
    this.tensionBus = null;
    this.watchBus = null;
    this.sfxBus = null;
    this.uiBus = null;
    this.reverbSendGain = null;
    this.reverbConvolver = null;
    this.reverbReturnGain = null;
    this.fountainPanner = null;
    this.gutterPanner = null;
    this.lampPanner0 = null;
    this.lampPanner1 = null;
    this.cafePanner = null;
    this.radioPanner = null;
    this.deskWatchPanner = null;
    this.radio947OpusLoaded = false;
    this.radio1033OpusLoaded = false;
    this.radioClipsProbed = false;
  }

  /* ------------------------------------------------------------------------ */
  /* Graph Construction                                                       */
  /* ------------------------------------------------------------------------ */

  private buildGraph(ctx: AudioContext): void {
    const now = ctx.currentTime;

    // 0. Pre-generate shared noise & IR buffers in memory (~0 KB external assets)
    this.whiteNoiseBuffer = createWhiteNoiseBuffer(ctx, 2.0);
    this.pinkNoiseBuffer = createPinkNoiseBuffer(ctx, 4.0);
    this.exteriorIR = createReverbIR(ctx, 1.6, 3.2);
    this.interiorIR = createReverbIR(ctx, 0.85, 4.0);
    this.currentIrIsExterior = true;

    // 1. Master Compressor -> Destination
    this.masterCompressor = ctx.createDynamicsCompressor();
    this.masterCompressor.threshold.setValueAtTime(-14, now);
    this.masterCompressor.knee.setValueAtTime(18, now);
    this.masterCompressor.ratio.setValueAtTime(4, now);
    this.masterCompressor.attack.setValueAtTime(0.006, now);
    this.masterCompressor.release.setValueAtTime(0.18, now);
    this.masterCompressor.connect(ctx.destination);

    this.masterGain = ctx.createGain();
    this.masterGain.gain.setValueAtTime(Math.max(GAIN_FLOOR, this.masterVolume), now);
    this.masterGain.connect(this.masterCompressor);

    // 2. Silence Gate (gates exterior, radio/interior, and tension during the 2.5s Twist Silence)
    this.silenceGateGain = ctx.createGain();
    this.silenceGateGain.gain.setValueAtTime(1.0, now);
    this.silenceGateGain.connect(this.masterGain);

    // 3. Shared Single ConvolverNode Send Bus
    this.reverbSendGain = ctx.createGain();
    this.reverbSendGain.gain.setValueAtTime(0.26, now);
    this.reverbConvolver = ctx.createConvolver();
    this.reverbConvolver.buffer = this.exteriorIR;
    this.reverbReturnGain = ctx.createGain();
    this.reverbReturnGain.gain.setValueAtTime(0.75, now);

    this.reverbSendGain.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbReturnGain);
    this.reverbReturnGain.connect(this.masterGain);

    // 4. Sub-buses
    this.exteriorBus = ctx.createGain();
    this.exteriorBus.gain.setValueAtTime(1.0, now);
    this.exteriorOcclusionFilter = ctx.createBiquadFilter();
    this.exteriorOcclusionFilter.type = 'lowpass';
    this.exteriorOcclusionFilter.frequency.setValueAtTime(18000, now);
    this.exteriorOcclusionFilter.Q.setValueAtTime(0.7, now);

    this.exteriorBus.connect(this.exteriorOcclusionFilter);
    this.exteriorOcclusionFilter.connect(this.silenceGateGain);
    const extRevTap = ctx.createGain();
    extRevTap.gain.setValueAtTime(0.22, now);
    this.exteriorOcclusionFilter.connect(extRevTap);
    extRevTap.connect(this.reverbSendGain);

    this.interiorBus = ctx.createGain();
    this.interiorBus.gain.setValueAtTime(0.2, now);
    this.interiorBus.connect(this.silenceGateGain);
    const intRevTap = ctx.createGain();
    intRevTap.gain.setValueAtTime(0.18, now);
    this.interiorBus.connect(intRevTap);
    intRevTap.connect(this.reverbSendGain);

    this.tensionBus = ctx.createGain();
    this.tensionBus.gain.setValueAtTime(1.0, now);
    this.tensionBus.connect(this.silenceGateGain);

    // Watch bus bypasses silenceGateGain so ticking emerges inside the total stillness
    this.watchBus = ctx.createGain();
    this.watchBus.gain.setValueAtTime(GAIN_FLOOR, now);
    this.watchBus.connect(this.masterGain);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.setValueAtTime(0.9, now);
    this.sfxBus.connect(this.masterGain);

    this.uiBus = ctx.createGain();
    this.uiBus.gain.setValueAtTime(0.85, now);
    this.uiBus.connect(this.masterGain);

    // 5. Create 7 Heroic HRTF PannerNodes (strictly <= 8)
    this.fountainPanner = this.createHrtfPanner(ctx, this.anchors.fountain, 1.8, 1.5, 22);
    this.fountainPanner.connect(this.exteriorBus);

    this.gutterPanner = this.createHrtfPanner(ctx, this.gutterPos, 1.4, 1.6, 18);
    this.gutterPanner.connect(this.exteriorBus);

    const lamp0Pos = this.anchors.lamps[0] ?? new THREE.Vector3(-6, 4.4, 6);
    const lamp1Pos = this.anchors.lamps[1] ?? new THREE.Vector3(6, 4.4, 6);
    this.lampPanner0 = this.createHrtfPanner(ctx, lamp0Pos, 2.0, 1.8, 24);
    this.lampPanner0.connect(this.exteriorBus);

    this.lampPanner1 = this.createHrtfPanner(ctx, lamp1Pos, 2.0, 1.8, 24);
    this.lampPanner1.connect(this.exteriorBus);

    this.cafePanner = this.createHrtfPanner(ctx, this.anchors.cafe, 1.8, 1.8, 20);
    this.cafePanner.connect(this.exteriorBus);

    this.radioPanner = this.createHrtfPanner(ctx, this.anchors.radio, 1.5, 1.4, 18);
    this.radioPanner.connect(this.interiorBus);

    this.deskWatchPanner = this.createHrtfPanner(ctx, this.anchors.deskWatch, 0.7, 1.3, 10);
    this.deskWatchPanner.connect(this.watchBus);

    // 6. Build the 5 synthesis engines
    this.buildStreetBedEngine(ctx, now);
    this.buildLampAndCafeEngine(ctx, now);
    this.buildRetroRadioEngine(ctx, now);
    this.buildTensionEngine(ctx, now);
  }

  private createHrtfPanner(
    ctx: AudioContext,
    pos: THREE.Vector3,
    refDistance: number,
    rolloffFactor: number,
    maxDistance: number
  ): PannerNode {
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = refDistance;
    panner.rolloffFactor = rolloffFactor;
    panner.maxDistance = maxDistance;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 360;
    panner.coneOuterGain = 1;
    setPannerPosition(panner, pos, ctx.currentTime, 0.015);
    return panner;
  }

  private buildStreetBedEngine(ctx: AudioContext, now: number): void {
    if (!this.pinkNoiseBuffer || !this.exteriorBus) return;

    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuffer;
    src.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(920, now);
    bp.Q.setValueAtTime(0.52, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.068, now);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.exteriorBus);
    src.start(now);

    this.streetBedSource = src;
  }

  private buildLampAndCafeEngine(ctx: AudioContext, now: number): void {
    const ballastWave = createSodiumBallastWave(ctx);

    const buildLamp = (panner: PannerNode | null, freq: number): OscillatorNode | null => {
      if (!panner) return null;
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(ballastWave);
      osc.frequency.setValueAtTime(freq, now);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(350, now);
      lp.Q.setValueAtTime(0.8, now);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.042, now);

      osc.connect(lp);
      lp.connect(g);
      g.connect(panner);
      osc.start(now);
      return osc;
    };

    this.lampOsc0 = buildLamp(this.lampPanner0, 120.0);
    this.lampOsc1 = buildLamp(this.lampPanner1, 120.32);

    // Closed café refrigerator hum (100 Hz + soft rattle)
    if (this.cafePanner && this.pinkNoiseBuffer) {
      const humOsc = ctx.createOscillator();
      humOsc.setPeriodicWave(createFridgeHumWave(ctx));
      humOsc.frequency.setValueAtTime(100, now);

      const humLp = ctx.createBiquadFilter();
      humLp.type = 'lowpass';
      humLp.frequency.setValueAtTime(250, now);

      const humGain = ctx.createGain();
      humGain.gain.setValueAtTime(0.036, now);

      humOsc.connect(humLp);
      humLp.connect(humGain);
      humGain.connect(this.cafePanner);
      humOsc.start(now);
      this.cafeHumOsc = humOsc;

      // Subtle mechanical compressor rattle
      const rattleSrc = ctx.createBufferSource();
      rattleSrc.buffer = this.pinkNoiseBuffer;
      rattleSrc.loop = true;

      const rattleBp = ctx.createBiquadFilter();
      rattleBp.type = 'bandpass';
      rattleBp.frequency.setValueAtTime(185, now);
      rattleBp.Q.setValueAtTime(5.0, now);

      const rattleGain = ctx.createGain();
      rattleGain.gain.setValueAtTime(0.012, now);

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(1.8, now);
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.setValueAtTime(0.005, now);
      lfo.connect(lfoDepth);
      lfoDepth.connect(rattleGain.gain);

      rattleSrc.connect(rattleBp);
      rattleBp.connect(rattleGain);
      rattleGain.connect(this.cafePanner);

      rattleSrc.start(now);
      lfo.start(now);
      this.cafeRattleSource = rattleSrc;
      this.cafeLfoOsc = lfo;
    }
  }

  private buildRetroRadioEngine(ctx: AudioContext, now: number): void {
    if (!this.whiteNoiseBuffer || !this.pinkNoiseBuffer || !this.radioPanner || !this.interiorBus) {
      return;
    }

    // Shared warm vintage speaker chain: input -> WaveShaper -> HP 280 -> LP 3400 -> spatial + overlay splits
    this.radioFilterInput = ctx.createGain();
    this.radioFilterInput.gain.setValueAtTime(1.0, now);

    const shaper = ctx.createWaveShaper();
    shaper.curve = createWarmTubeCurve(2.5);
    shaper.oversample = '2x';

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(280, now);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(3400, now);
    lp.Q.setValueAtTime(0.9, now);

    this.radioFilterInput.connect(shaper);
    shaper.connect(hp);
    hp.connect(lp);

    this.radioSpatialGain = ctx.createGain();
    this.radioSpatialGain.gain.setValueAtTime(0.55, now);
    lp.connect(this.radioSpatialGain);
    this.radioSpatialGain.connect(this.radioPanner);

    this.radioOverlayGain = ctx.createGain();
    this.radioOverlayGain.gain.setValueAtTime(GAIN_FLOOR, now);
    lp.connect(this.radioOverlayGain);
    this.radioOverlayGain.connect(this.interiorBus);

    // Static bed: Bandpass 800-3200 Hz (center ~1650 Hz, Q=1.2)
    const staticSrc = ctx.createBufferSource();
    staticSrc.buffer = this.whiteNoiseBuffer;
    staticSrc.loop = true;

    const staticBp = ctx.createBiquadFilter();
    staticBp.type = 'bandpass';
    staticBp.frequency.setValueAtTime(1650, now);
    staticBp.Q.setValueAtTime(1.2, now);

    this.radioStaticGain = ctx.createGain();
    this.radioStaticGain.gain.setValueAtTime(0.14, now);

    staticSrc.connect(staticBp);
    staticBp.connect(this.radioStaticGain);
    this.radioStaticGain.connect(this.radioFilterInput);
    staticSrc.start(now);
    this.radioStaticSource = staticSrc;

    // Heterodyne carrier whistle
    this.radioHeterodyneOsc = ctx.createOscillator();
    this.radioHeterodyneOsc.type = 'sine';
    this.radioHeterodyneOsc.frequency.setValueAtTime(1800, now);

    this.radioHeterodyneGain = ctx.createGain();
    this.radioHeterodyneGain.gain.setValueAtTime(GAIN_FLOOR, now);

    this.radioHeterodyneOsc.connect(this.radioHeterodyneGain);
    this.radioHeterodyneGain.connect(this.radioFilterInput);
    this.radioHeterodyneOsc.start(now);

    // Station 94.7 MHz bus (muted retro formant murmur + time pips + DTMF 1-4-1-1)
    this.radio947Gain = ctx.createGain();
    this.radio947Gain.gain.setValueAtTime(GAIN_FLOOR, now);
    this.radio947Gain.connect(this.radioFilterInput);

    const v947Osc = ctx.createOscillator();
    v947Osc.type = 'sawtooth';
    v947Osc.frequency.setValueAtTime(128, now);

    const v947F1 = ctx.createBiquadFilter();
    v947F1.type = 'bandpass';
    v947F1.frequency.setValueAtTime(560, now);
    v947F1.Q.setValueAtTime(4.5, now);

    const v947F2 = ctx.createBiquadFilter();
    v947F2.type = 'bandpass';
    v947F2.frequency.setValueAtTime(1320, now);
    v947F2.Q.setValueAtTime(5.0, now);

    this.radio947VoiceGain = ctx.createGain();
    this.radio947VoiceGain.gain.setValueAtTime(0.055, now);

    // Gentle speech-cadence LFO on pitch & formant
    const lfo947 = ctx.createOscillator();
    lfo947.type = 'sine';
    lfo947.frequency.setValueAtTime(2.3, now);
    const lfo947Pitch = ctx.createGain();
    lfo947Pitch.gain.setValueAtTime(12, now);
    const lfo947Formant = ctx.createGain();
    lfo947Formant.gain.setValueAtTime(140, now);
    lfo947.connect(lfo947Pitch);
    lfo947Pitch.connect(v947Osc.frequency);
    lfo947.connect(lfo947Formant);
    lfo947Formant.connect(v947F1.frequency);

    v947Osc.connect(v947F1);
    v947Osc.connect(v947F2);
    v947F1.connect(this.radio947VoiceGain);
    v947F2.connect(this.radio947VoiceGain);
    this.radio947VoiceGain.connect(this.radio947Gain);

    v947Osc.start(now);
    lfo947.start(now);
    this.radio947VoiceOsc = v947Osc;
    this.radio947Lfo = lfo947;

    // Station 103.3 MHz bus (warm cassette tape hiss + low muffled voice-cadence formant synth)
    this.radio1033Gain = ctx.createGain();
    this.radio1033Gain.gain.setValueAtTime(GAIN_FLOOR, now);
    this.radio1033Gain.connect(this.radioFilterInput);

    const hissSrc = ctx.createBufferSource();
    hissSrc.buffer = this.pinkNoiseBuffer;
    hissSrc.loop = true;
    const hissHp = ctx.createBiquadFilter();
    hissHp.type = 'highpass';
    hissHp.frequency.setValueAtTime(1750, now);
    const hissGain = ctx.createGain();
    hissGain.gain.setValueAtTime(0.045, now);
    hissSrc.connect(hissHp);
    hissHp.connect(hissGain);
    hissGain.connect(this.radio1033Gain);
    hissSrc.start(now);
    this.radio1033HissSource = hissSrc;

    const v1033Osc = ctx.createOscillator();
    v1033Osc.type = 'sawtooth';
    v1033Osc.frequency.setValueAtTime(118, now);

    const v1033Formant = ctx.createBiquadFilter();
    v1033Formant.type = 'bandpass';
    v1033Formant.frequency.setValueAtTime(480, now);
    v1033Formant.Q.setValueAtTime(4.2, now);

    const v1033Env = ctx.createGain();
    v1033Env.gain.setValueAtTime(GAIN_FLOOR, now);

    v1033Osc.connect(v1033Formant);
    v1033Formant.connect(v1033Env);
    v1033Env.connect(this.radio1033Gain);
    v1033Osc.start(now);

    this.radio1033VoiceOsc = v1033Osc;
    this.radio1033FormantFilter = v1033Formant;
    this.radio1033VoiceEnvGain = v1033Env;
  }

  private buildTensionEngine(ctx: AudioContext, now: number): void {
    if (!this.tensionBus) return;

    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.setValueAtTime(40.0, now);

    const oscB = ctx.createOscillator();
    oscB.type = 'sine';
    oscB.frequency.setValueAtTime(41.8, now);

    // Subtle 80 Hz warmth harmonic so smaller laptop speakers still feel the dread
    const oscWarm = ctx.createOscillator();
    oscWarm.type = 'triangle';
    oscWarm.frequency.setValueAtTime(80.0, now);
    const warmGain = ctx.createGain();
    warmGain.gain.setValueAtTime(0.14, now);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(160, now);
    lp.Q.setValueAtTime(0.7, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(GAIN_FLOOR, now);

    oscA.connect(lp);
    oscB.connect(lp);
    oscWarm.connect(warmGain);
    warmGain.connect(lp);
    lp.connect(g);
    g.connect(this.tensionBus);

    oscA.start(now);
    oscB.start(now);
    oscWarm.start(now);

    this.tensionOscA = oscA;
    this.tensionOscB = oscB;
    this.tensionOscWarm = oscWarm;
    this.tensionFilter = lp;
    this.tensionGain = g;
  }

  /* ------------------------------------------------------------------------ */
  /* State Application & Dynamic Updates                                      */
  /* ------------------------------------------------------------------------ */

  private applyAllState(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.setMasterVolume(this.masterVolume);
    this.setListenerPose(this.listenerPos, this.listenerForward, this.listenerUp);
    this.setSpatialAnchors(this.anchors);
    this.applyZoneAcoustics(now);
    this.setTension(this.tensionLevel);
    this.applyRadioRouting(now);
    this.applyRadioTuning(now);
    this.startWatchTicking(this.watchTickingActive);
  }

  private applyZoneAcoustics(now: number): void {
    if (!this.exteriorOcclusionFilter || !this.exteriorBus || !this.interiorBus) return;

    const isExterior = this.currentZone === 'exterior';
    const targetCutoff = isExterior
      ? 18000
      : this.currentZone === 'study' && this.nearStudyWindow
        ? 2200
        : 550;

    // Time constant 0.11s -> ~95% glide in 0.35s
    smoothParam(this.exteriorOcclusionFilter.frequency, targetCutoff, now, 0.11);

    const targetExtGain = isExterior
      ? 1.0
      : this.currentZone === 'hallway'
        ? 0.44
        : this.currentZone === 'study' && this.nearStudyWindow
          ? 0.56
          : 0.28;
    smoothParam(this.exteriorBus.gain, targetExtGain, now, 0.14);

    const targetIntGain = isExterior
      ? 0.14
      : this.currentZone === 'hallway'
        ? 0.52
        : this.currentZone === 'apartment'
          ? 1.0
          : 0.68;
    smoothParam(this.interiorBus.gain, targetIntGain, now, 0.14);

    // Smoothly swap shared ConvolverNode IR between exterior (1.6s) and interior (0.85s)
    if (this.currentIrIsExterior !== isExterior && this.reverbConvolver && this.reverbReturnGain) {
      this.currentIrIsExterior = isExterior;
      const targetIR = isExterior ? this.exteriorIR : this.interiorIR;
      if (targetIR) {
        if (this.irSwapTimeout !== null) {
          clearTimeout(this.irSwapTimeout);
        }
        smoothParam(this.reverbReturnGain.gain, GAIN_FLOOR, now, 0.02);
        this.irSwapTimeout = setTimeout(() => {
          this.irSwapTimeout = null;
          if (!this.ctx || !this.reverbConvolver || !this.reverbReturnGain || this.disposed) return;
          this.reverbConvolver.buffer = targetIR;
          smoothParam(this.reverbReturnGain.gain, 0.75, this.ctx.currentTime, 0.05);
        }, 75);
      }
    }
  }

  private applyRadioRouting(now: number): void {
    if (!this.radioSpatialGain || !this.radioOverlayGain) return;
    if (this.radioOverlayActive) {
      smoothParam(this.radioSpatialGain.gain, 0.24, now, 0.06);
      smoothParam(this.radioOverlayGain.gain, 0.58, now, 0.06);
    } else {
      smoothParam(this.radioSpatialGain.gain, 0.56, now, 0.06);
      smoothParam(this.radioOverlayGain.gain, GAIN_FLOOR, now, 0.06);
    }
  }

  private applyRadioTuning(now: number): void {
    if (
      !this.radioStaticGain ||
      !this.radioHeterodyneOsc ||
      !this.radioHeterodyneGain ||
      !this.radio947Gain ||
      !this.radio1033Gain
    ) {
      return;
    }

    const d947 = Math.abs(this.radioFrequency - STATION_947);
    const d1033 = Math.abs(this.radioFrequency - STATION_1033);
    const s947 = Math.pow(clamp(1 - d947 / 0.48, 0, 1), 2);
    const s1033 = Math.pow(clamp(1 - d1033 / 0.48, 0, 1), 2);
    const maxLock = Math.max(s947, s1033);

    // Static clears smoothly as we lock onto either station, keeping warm analog floor
    const staticLevel = 0.16 * (1 - 0.84 * maxLock);
    smoothParam(this.radioStaticGain.gain, Math.max(GAIN_FLOOR, staticLevel), now, 0.035);

    // Heterodyne carrier whistle drops smoothly toward 0 Hz near 94.7 or 103.3
    const minDist = Math.min(d947, d1033);
    if (minDist < 1.8) {
      const hetFreq = 18 + (minDist / 1.8) * 2780;
      smoothParam(this.radioHeterodyneOsc.frequency, hetFreq, now, 0.025);
      // Peaks gently on the shoulders of the station, drops cleanly at exact center
      const shoulder =
        minDist < 0.06
          ? minDist / 0.06
          : clamp(1 - (minDist - 0.06) / 1.65, 0, 1);
      const hetGain = Math.max(GAIN_FLOOR, shoulder * 0.032);
      smoothParam(this.radioHeterodyneGain.gain, hetGain, now, 0.03);
    } else {
      smoothParam(this.radioHeterodyneGain.gain, GAIN_FLOOR, now, 0.04);
    }

    smoothParam(this.radio947Gain.gain, Math.max(GAIN_FLOOR, s947 * 0.92), now, 0.04);
    smoothParam(this.radio1033Gain.gain, Math.max(GAIN_FLOOR, s1033 * 0.92), now, 0.04);
  }

  private updateNearestLamps(now: number): void {
    const lamps = this.anchors.lamps;
    if (!this.lampPanner0 || !this.lampPanner1 || lamps.length === 0) return;

    let idx0 = 0;
    let idx1 = lamps.length > 1 ? 1 : 0;
    let d0 = Number.POSITIVE_INFINITY;
    let d1 = Number.POSITIVE_INFINITY;

    for (let i = 0; i < lamps.length; i++) {
      const dSq = this.listenerPos.distanceToSquared(lamps[i]);
      if (dSq < d0) {
        d1 = d0;
        idx1 = idx0;
        d0 = dSq;
        idx0 = i;
      } else if (dSq < d1) {
        d1 = dSq;
        idx1 = i;
      }
    }

    setPannerPosition(this.lampPanner0, lamps[idx0], now, 0.08);
    setPannerPosition(this.lampPanner1, lamps[idx1], now, 0.08);
  }

  private spawnPostRainDrip(now: number): void {
    if (!this.fountainPanner || !this.gutterPanner) return;
    const useFountain = Math.random() < 0.64;
    const targetPanner = useFountain ? this.fountainPanner : this.gutterPanner;
    const f0 = 900 + Math.random() * 2900;
    const dur = 0.016 + Math.random() * 0.029;
    const peak = useFountain ? 0.07 + Math.random() * 0.05 : 0.055 + Math.random() * 0.04;
    this.scheduleMinnaertBubble(targetPanner, now, f0, dur, peak);
  }

  private updateRadioStations(dt: number, now: number): void {
    if (!this.ctx) return;
    const d947 = Math.abs(this.radioFrequency - STATION_947);
    const d1033 = Math.abs(this.radioFrequency - STATION_1033);

    // Station 94.7 MHz: DTMF 1-4-1-1 every ~4.8s + retro broadcast time-pips
    if (d947 < 0.36 && this.radio947Gain) {
      this.radio947DtmfTimer -= dt;
      if (this.radio947DtmfTimer <= 0) {
        this.radio947DtmfTimer = 4.8;
        this.triggerDtmfSequenceOnNode('1411', this.radio947Gain);
      }

      if (!this.radio947OpusLoaded) {
        this.radio947PipTimer -= dt;
        if (this.radio947PipTimer <= 0) {
          this.radio947PipTimer = 10.5;
          this.scheduleRadioTimePips(this.radio947Gain, now);
        }
      }
    }

    // Station 103.3 MHz: Organic muffled cassette voice cadence (if no .opus recording loaded)
    if (d1033 < 0.36 && !this.radio1033OpusLoaded && this.radio1033VoiceEnvGain && this.radio1033VoiceOsc && this.radio1033FormantFilter) {
      this.radio1033CadenceTimer -= dt;
      if (this.radio1033CadenceTimer <= 0) {
        const isPause = Math.random() < 0.28;
        if (isPause) {
          smoothParam(this.radio1033VoiceEnvGain.gain, GAIN_FLOOR, now, 0.06);
          this.radio1033CadenceTimer = 0.45 + Math.random() * 0.65;
        } else {
          const pitch = 112 + Math.random() * 34;
          const formant = 420 + Math.random() * 420;
          smoothParam(this.radio1033VoiceOsc.frequency, pitch, now, 0.045);
          smoothParam(this.radio1033FormantFilter.frequency, formant, now, 0.05);
          smoothParam(this.radio1033VoiceEnvGain.gain, 0.052 + Math.random() * 0.025, now, 0.04);
          this.radio1033CadenceTimer = 0.16 + Math.random() * 0.24;
        }
      }
    }
  }

  private triggerDtmfSequenceOnNode(digits: string, destination: AudioNode): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const baseTime = ctx.currentTime + 0.02;
    const toneDur = 0.14;
    const gapDur = 0.11;
    let idx = 0;

    for (let i = 0; i < digits.length; i++) {
      const pair = DTMF_TABLE[digits[i]];
      if (!pair) continue;

      const t = baseTime + idx * (toneDur + gapDur);
      const oscLow = ctx.createOscillator();
      const oscHigh = ctx.createOscillator();
      oscLow.type = 'sine';
      oscHigh.type = 'sine';
      oscLow.frequency.setValueAtTime(pair[0], t);
      oscHigh.frequency.setValueAtTime(pair[1], t);

      const g = ctx.createGain();
      g.gain.setValueAtTime(GAIN_FLOOR, t);
      g.gain.linearRampToValueAtTime(0.095, t + 0.008);
      g.gain.setValueAtTime(0.095, t + toneDur - 0.012);
      g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, t + toneDur);

      oscLow.connect(g);
      oscHigh.connect(g);
      g.connect(destination);

      oscLow.start(t);
      oscHigh.start(t);
      oscLow.stop(t + toneDur + 0.015);
      oscHigh.stop(t + toneDur + 0.015);
      idx++;
    }
  }

  private scheduleRadioTimePips(destination: AudioNode, now: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    for (let i = 0; i < 4; i++) {
      const t = now + i * 0.65;
      const dur = i === 3 ? 0.24 : 0.075;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1000, t);

      const g = ctx.createGain();
      g.gain.setValueAtTime(GAIN_FLOOR, t);
      g.gain.linearRampToValueAtTime(0.045, t + 0.006);
      g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, t + dur);

      osc.connect(g);
      g.connect(destination);
      osc.start(t);
      osc.stop(t + dur + 0.015);
    }
  }

  private triggerWatchTick(now: number, isTock: boolean): void {
    if (!this.ctx || !this.deskWatchPanner || !this.whiteNoiseBuffer) return;
    const ctx = this.ctx;

    // Delicate mechanical escapement click
    const clickSrc = ctx.createBufferSource();
    clickSrc.buffer = this.whiteNoiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(isTock ? 2950 : 3450, now);
    bp.Q.setValueAtTime(4.8, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(GAIN_FLOOR, now);
    g.gain.linearRampToValueAtTime(isTock ? 0.075 : 0.095, now + 0.0015);
    g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.011);

    clickSrc.connect(bp);
    bp.connect(g);
    g.connect(this.deskWatchPanner);
    clickSrc.start(now, Math.random() * 1.2, 0.016);

    // Micro metallic balance-wheel resonance
    const ping = ctx.createOscillator();
    ping.type = 'sine';
    ping.frequency.setValueAtTime(isTock ? 4550 : 5150, now);
    const pingG = ctx.createGain();
    pingG.gain.setValueAtTime(GAIN_FLOOR, now);
    pingG.gain.linearRampToValueAtTime(isTock ? 0.018 : 0.024, now + 0.001);
    pingG.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + 0.009);

    ping.connect(pingG);
    pingG.connect(this.deskWatchPanner);
    ping.start(now);
    ping.stop(now + 0.014);
  }

  /* ------------------------------------------------------------------------ */
  /* Reusable Synthesis Primitives                                            */
  /* ------------------------------------------------------------------------ */

  private scheduleMinnaertBubble(
    destination: AudioNode,
    startTime: number,
    f0: number,
    durationSec: number,
    peakGain: number
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, startTime);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.35, startTime + durationSec);

    const g = ctx.createGain();
    g.gain.setValueAtTime(GAIN_FLOOR, startTime);
    g.gain.linearRampToValueAtTime(Math.max(GAIN_FLOOR, peakGain), startTime + 0.0025);
    g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, startTime + durationSec);

    osc.connect(g);
    g.connect(destination);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.01);
  }

  private scheduleWoodCreak(
    destination: AudioNode,
    startTime: number,
    peakGain: number,
    durationSec = 0.16,
    freqStart = 680,
    freqEnd = 960
  ): void {
    if (!this.ctx || !this.whiteNoiseBuffer) return;
    const ctx = this.ctx;

    const src = ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(10.5, startTime);
    bp.frequency.setValueAtTime(freqStart, startTime);
    bp.frequency.exponentialRampToValueAtTime(freqEnd, startTime + durationSec * 0.6);
    bp.frequency.exponentialRampToValueAtTime(freqStart * 1.08, startTime + durationSec);

    const g = ctx.createGain();
    g.gain.setValueAtTime(GAIN_FLOOR, startTime);
    g.gain.linearRampToValueAtTime(Math.max(GAIN_FLOOR, peakGain), startTime + durationSec * 0.25);
    g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, startTime + durationSec);

    src.connect(bp);
    bp.connect(g);
    g.connect(destination);
    src.start(startTime, Math.random() * 0.9, durationSec + 0.02);
  }

  private playNoiseBurst(
    destination: AudioNode,
    startTime: number,
    centerFreq: number,
    q: number,
    durationSec: number,
    peakGain: number
  ): void {
    if (!this.ctx || !this.whiteNoiseBuffer) return;
    const ctx = this.ctx;

    const src = ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(centerFreq, startTime);
    bp.Q.setValueAtTime(q, startTime);

    const g = ctx.createGain();
    g.gain.setValueAtTime(GAIN_FLOOR, startTime);
    g.gain.linearRampToValueAtTime(Math.max(GAIN_FLOOR, peakGain), startTime + 0.004);
    g.gain.exponentialRampToValueAtTime(GAIN_FLOOR, startTime + durationSec);

    src.connect(bp);
    bp.connect(g);
    g.connect(destination);
    src.start(startTime, Math.random() * 1.0, durationSec + 0.015);
  }

  /* ------------------------------------------------------------------------ */
  /* Optional Human .opus Radio Clip Hook (Silently Falls Back if Missing)    */
  /* ------------------------------------------------------------------------ */

  private async probeOptionalRadioClips(): Promise<void> {
    if (!this.ctx || this.disposed) return;

    const tryLoadClip = async (
      url: string,
      targetBus: GainNode | null,
      onLoaded: (src: AudioBufferSourceNode) => void
    ): Promise<void> => {
      if (!this.ctx || !targetBus || this.disposed) return;
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const contentType = res.headers.get('content-type') ?? '';
        // Guard against SPA dev-server HTML fallback returning 200 OK
        if (contentType.includes('text/html')) return;

        const arrayBuf = await res.arrayBuffer();
        if (!this.ctx || this.disposed || arrayBuf.byteLength === 0) return;

        const audioBuf = await this.ctx.decodeAudioData(arrayBuf.slice(0));
        if (!this.ctx || this.disposed) return;

        const src = this.ctx.createBufferSource();
        src.buffer = audioBuf;
        src.loop = true;
        src.connect(targetBus);
        src.start(this.ctx.currentTime);
        onLoaded(src);
      } catch {
        // Silent fallback to 100% procedural radio synthesis
      }
    };

    await Promise.all([
      tryLoadClip('/audio/radio_947.opus', this.radio947Gain, (src) => {
        this.radio947OpusLoaded = true;
        this.radio947OpusSource = src;
        if (this.ctx && this.radio947VoiceGain) {
          smoothParam(this.radio947VoiceGain.gain, GAIN_FLOOR, this.ctx.currentTime, 0.05);
        }
      }),
      tryLoadClip('/audio/radio_1033.opus', this.radio1033Gain, (src) => {
        this.radio1033OpusLoaded = true;
        this.radio1033OpusSource = src;
        if (this.ctx && this.radio1033VoiceEnvGain) {
          smoothParam(this.radio1033VoiceEnvGain.gain, GAIN_FLOOR, this.ctx.currentTime, 0.05);
        }
      }),
    ]);
  }
}

export const audioDirector = new AudioDirector();
