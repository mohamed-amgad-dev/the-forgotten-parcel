# PROJECT_STATE.md — «الطرد المنسي» (The Forgotten Parcel)
> Snapshot Date: 2026-11-27 | Milestone: **Phase 2 Complete — Optional 1–4 Player Serverless P2P Co-op & `?qa=1` Visual QA Mode Verified**

---

## 1. Current Status & Verification Summary

- **Build & Typecheck**: `cmd /c "npx tsc --noEmit && npm run build"` passes cleanly (`0` TypeScript errors, `324ms` Vite build time).
- **Bundle Budget**: `dist/` total is **1.545 MB raw** (`~516 KB` gzipped — well under the `5 MB` Poki / competition budget), with `peerjs` isolated in its own `86.67 kB` chunk (`23.11 kB` gzip).
- **Live 2-Tab Browser Co-op & Visual QA** (verified on `http://localhost:4175/?qa=1`, `1280×720`, 0 console/page/WebGL errors):
  - **100% Solo Preservation**: Single-click «ادخل الميدان» solo entry, solo HUD, and original story remain completely untouched and open zero network connections.
  - **2-Tab Live Co-op Sync**: Verified Host (`كريم`) creating a short room code (`25V25` / `F8VBU`) and Guest (`سامي`) joining via `?room=<CODE>` invite URL (`2/4` roster synced on both tabs).
  - **Live Avatars & Volumetric Pocket Flashlights**: Verified remote courier silhouette, subtle reflective color accent, distance-faded nameplate, 3D world ping ripple ring, and vivid sweeping volumetric flashlight beam + non-shadow-casting `SpotLight` illuminating the wet plaza & café facade.
  - **Shared World State & Quiet Communication**: Verified real-time sync of clue discovery (`0/7 -> 1/7`), full climax snapshot sync (`7/7` + unlocked study room), quiet whisper chat (`T`), and restrained `1–4` atmospheric signals (`تعال هنا`).
  - **Fast Dev Visual QA (`?qa=1`)**: Verified instant viewpoint jumps (`N1`–`N5`), `C2` sync trigger, and `Climax` jump toolbar (strictly hidden when `?qa=1` is absent).
  - **Note on Windows PowerShell**: `npm.ps1`/`npx.ps1` are blocked by local ExecutionPolicy; always run via `cmd /c npm ...` and `cmd /c npx ...`.

---

## 2. Implemented Architecture (`src/`)

### Core Data, State Machine & Bilingual Locales
- `src/types/game.ts`: Strict types for Phase 1 story (`GameAct`, `PlayerZone`, `SurfaceType`, `ClueId`, `DeductionId`, `SerializableWorldState`, `GameEvent`) and Phase 2 co-op (`PlayerSnapshot` with `pitch`/`flashlightDir`/`color`/`isHost`/`isSpeaking`, `SessionMeta`, `CoopPacket` wire protocol, `CoopSignalType`, `CoopChatMessage`, `CoopWorldPing`, `QaViewpointId`).
- `src/store/useGameStore.ts`: Zustand `StoryStateMachine` with deterministic `reduceWorldState` + `dispatchGameEvent(event, actorId?, options?)`, `registerCoopEventSender` network bridge hook, teammate-attributed quiet toasts (`actorName`), shared `TWIST` 2.5s silence & `EPILOGUE` window overlay sync across all peers, capped whisper chat/ping state, and `qaPrepareClimaxState()`.
- `src/data/clues.json`, `src/data/deductions.json`, `src/data/locales/ar.json`, `src/data/locales/en.json`: **311 AR/EN keys with 100% parity**; authentic restrained Egyptian Arabic for diegetic documents + clean MSA for UI/co-op + natural English for judges.

### Serverless P2P Co-op & Opt-In Voice (`src/net/`)
- `src/net/CoopManager.ts`: Serverless hybrid P2P star-topology transport combining **PeerJS (`peerjs`) WebRTC DataChannels** (5-char unambiguous room codes, Google STUN ICE servers, max 4 players with `room_full` rejection) and an automatic **same-origin `BroadcastChannel` bridge** with 256-ID LRU deduplication (`seenMsgIds`) for instant local/multi-tab resilience. Handles ~15 Hz delta-culled pose streaming into a zero-React-churn `remotePoseBuffer`, authoritative Host event/snapshot sync, `2.5s` anti-spam signal cooldowns, and `?room=` invite URLs.
- `src/net/VoiceChatManager.ts`: Strictly opt-in PeerJS WebRTC `MediaConnection` voice chat (never requests mic permission until clicked), ~6 Hz `AnalyserNode` RMS speaking detection, gentle `0.75` playback volume, and non-blocking graceful fallback on denied/unavailable microphones.

### 3D World, Post-Rain Graphics & Remote Courier Avatars (`WebGL 2`)
- `src/engine/world/ProceduralTextures.ts`, `WetAsphaltShader.ts`, `PlanarReflector.ts`, `WorldBuilder.ts`, `ParcelInspector3D.ts`, `AssetRegistry.ts`: Connected 5-node post-rain Cairo square (`N1`–`N5`), Lagarde wet asphalt + 512px horizontal planar puddle reflections (`REFLECTION_LAYER = 1`), sculpted delivery scooter, Building #14 backlit Apt #3 window, and closed «قهوة الرصيف» café.
- `src/engine/world/RemotePlayersManager.ts`: Standalone zero-allocation 60 FPS manager for up to 3 remote night-courier avatars (wet rain trenchcoat, satchel, reflective color trim, fake-AO contact shadow, procedural breathing & velocity-driven walking stride, non-shadow-casting `THREE.SpotLight` (`castShadow = false`) + Fresnel volumetric additive flashlight beam cone + emissive lens enabled on `REFLECTION_LAYER = 1` for puddle reflections, distance-faded canvas name tags hidden during `TWIST`/`EPILOGUE`, pooled 3D world ping ripples, and full `.dispose()`).
- `src/engine/SceneLightingDirector.ts`, `FPSController.ts`, `InteractionSystem.ts`, `GameEngine.ts`, `AudioDirector.ts`: 60 FPS hot loop, `N8AO + Bloom + Vignette + AGX + SMAA`, BVH capsule collision + `teleportTo()` for elevated QA jumps, co-op `T` chat & `1–4` quiet signal shortcuts, 5 procedural Web Audio engines + subtle stereo-panned `playPingChime()`.

### Bilingual React 19 UI (`src/ui/`)
- Phase 1: `TitleScreen.tsx`, `HUD.tsx`, `InspectionOverlay.tsx`, `DeductionBoard.tsx`, `RadioTunerOverlay.tsx`, `KeypadOverlay.tsx`, `PauseMenu.tsx`, `EpilogueOverlay.tsx`.
- Phase 2: `CoopLobbyPanel.tsx` (create/join/copy invite link/roster/transport badge, auto-opens on `?room=XXXX`), `CoopChatPanel.tsx` (fading whisper log, `1–4` quiet signals, `T` quick text input, hidden in solo/`TWIST`/`EPILOGUE`), `QaToolbar.tsx` (strictly gated on `?qa=1` for rapid N1–N5 viewpoint jumps and co-op/climax testing).

---

## 3. Quick Start & Co-op / QA URLs (Windows)

```powershell
# Development server
cmd /c "npm run dev"

# Typecheck + production build
cmd /c "npx tsc --noEmit && npm run build"

# Serve production build locally
cmd /c "npm run preview -- --port 4175 --bypass-lock"
```

- **Normal Solo / Co-op**: `http://localhost:4175/`
- **Direct Co-op Invite Link**: `http://localhost:4175/?room=<CODE>`
- **Developer Visual QA Mode**: `http://localhost:4175/?qa=1`
