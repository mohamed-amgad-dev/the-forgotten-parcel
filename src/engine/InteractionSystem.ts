import * as THREE from 'three';
import {
  canOpenParcelOnDesk,
  useGameStore,
} from '../store/useGameStore';
import type { HoveredInteractable } from '../types/game';
import { audioDirector } from './AudioDirector';
import type { WorldInteractable } from './world/WorldBuilder';

const DEFAULT_MAX_DISTANCE = 3.2;
const HARD_MAX_DISTANCE = 3.2;

const _centerNdc = new THREE.Vector2(0, 0);

export interface InteractionCallbacks {
  onExitPointerLock: () => void;
  onFocusWindow: () => void;
  onStartTwistSilence: () => void;
}

export class InteractionSystem {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly raycaster = new THREE.Raycaster();
  private readonly interactableMeshes: THREE.Object3D[] = [];
  private readonly meshToEntry = new Map<THREE.Object3D, WorldInteractable>();
  private readonly callbacks: InteractionCallbacks;

  private currentHoveredEntry: WorldInteractable | null = null;
  private currentHoveredId: string | null = null;
  private currentActionKey: string | null = null;

  constructor(
    camera: THREE.PerspectiveCamera,
    interactables: WorldInteractable[],
    callbacks: InteractionCallbacks,
  ) {
    this.camera = camera;
    this.callbacks = callbacks;
    this.raycaster.far = HARD_MAX_DISTANCE;

    for (const entry of interactables) {
      entry.object.traverse((child: THREE.Object3D) => {
        if ((child as THREE.Mesh).isMesh) {
          this.interactableMeshes.push(child);
          this.meshToEntry.set(child, entry);
        }
      });
    }
  }

  public update(): void {
    const state = useGameStore.getState();
    const act = state.worldState.act;
    if (
      state.activeOverlay !== 'none' ||
      act === 'BOOT' ||
      act === 'TITLE' ||
      act === 'EPILOGUE'
    ) {
      this.clearHover();
      return;
    }

    this.raycaster.setFromCamera(_centerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(
      this.interactableMeshes,
      false,
    );

    let matchedEntry: WorldInteractable | null = null;
    let matchedDistance = HARD_MAX_DISTANCE;

    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      const entry = this.meshToEntry.get(hit.object);
      if (!entry) continue;

      const limit = Math.min(
        entry.maxDistance ?? DEFAULT_MAX_DISTANCE,
        HARD_MAX_DISTANCE,
      );
      if (hit.distance > limit) continue;

      if (!this.isInteractableActive(entry, state.worldState)) {
        continue;
      }

      matchedEntry = entry;
      matchedDistance = hit.distance;
      break;
    }

    if (!matchedEntry) {
      this.clearHover();
      return;
    }

    const actionKey = this.resolveActionKey(matchedEntry, state.worldState);

    // Only touch Zustand when hovered ID or actionKey actually changes (0 60Hz re-renders)
    if (
      matchedEntry.id === this.currentHoveredId &&
      actionKey === this.currentActionKey
    ) {
      return;
    }

    this.currentHoveredEntry = matchedEntry;
    this.currentHoveredId = matchedEntry.id;
    this.currentActionKey = actionKey;

    const payload: HoveredInteractable = {
      id: matchedEntry.id,
      inspectableId: matchedEntry.inspectableId,
      clueId: matchedEntry.clueId,
      extraId: matchedEntry.extraId,
      labelKey: matchedEntry.labelKey,
      actionKey,
      keyHint: matchedEntry.keyHint,
      distance: matchedDistance,
    };
    state.setHoveredInteractable(payload);
  }

  private isInteractableActive(
    entry: WorldInteractable,
    worldState: ReturnType<typeof useGameStore.getState>['worldState'],
  ): boolean {
    if (
      entry.inspectableId === 'study_keypad' &&
      worldState.studyDoorUnlocked
    ) {
      return false;
    }
    if (
      entry.inspectableId === 'building_door' &&
      worldState.buildingGateOpened
    ) {
      return false;
    }
    if (
      entry.inspectableId === 'study_window' &&
      !worldState.parcelOpened
    ) {
      return false;
    }
    return true;
  }

  private resolveActionKey(
    entry: WorldInteractable,
    worldState: ReturnType<typeof useGameStore.getState>['worldState'],
  ): string {
    if (
      entry.inspectableId === 'parcel' &&
      entry.clueId === 'C7' &&
      canOpenParcelOnDesk(worldState)
    ) {
      return 'hud.actions.openParcel';
    }
    return entry.actionKey;
  }

  public clearHover(): void {
    if (this.currentHoveredId !== null) {
      this.currentHoveredEntry = null;
      this.currentHoveredId = null;
      this.currentActionKey = null;
      useGameStore.getState().setHoveredInteractable(null);
    }
  }

  public interactWithHovered(): boolean {
    const entry = this.currentHoveredEntry;
    if (!entry) return false;

    const store = useGameStore.getState();
    if (store.activeOverlay !== 'none') return false;

    const { worldState } = store;

    switch (entry.inspectableId) {
      case 'parcel': {
        if (entry.clueId === 'C7') {
          if (canOpenParcelOnDesk(worldState)) {
            this.callbacks.onExitPointerLock();
            const res = store.openParcelOnDesk();
            if (res.accepted) {
              this.callbacks.onStartTwistSilence();
            }
            return true;
          }
          if (worldState.parcelOpened) {
            this.callbacks.onExitPointerLock();
            audioDirector.playUiClick('paper');
            store.setActiveOverlay('inspect_parcel', 'C7');
            return true;
          }
          // Before D3 is solved: emit grounded reminder toast via openParcelOnDesk
          audioDirector.playUiClick('error');
          store.openParcelOnDesk();
          return true;
        }

        // Scooter parcel (C1)
        store.discoverClue('C1');
        audioDirector.playUiClick('paper');
        this.callbacks.onExitPointerLock();
        store.setActiveOverlay('inspect_parcel', 'C1');
        return true;
      }

      case 'radio': {
        store.discoverClue('C5');
        audioDirector.playUiClick('lock_tick');
        this.callbacks.onExitPointerLock();
        store.setActiveOverlay('radio', 'C5');
        return true;
      }

      case 'study_keypad': {
        if (worldState.studyDoorUnlocked) return false;
        audioDirector.playUiClick('lock_tick');
        this.callbacks.onExitPointerLock();
        store.setActiveOverlay('keypad', 'study_keypad');
        return true;
      }

      case 'building_door': {
        store.openBuildingGate();
        audioDirector.playUiClick('door');
        this.clearHover();
        return true;
      }

      case 'apartment_door': {
        store.enterApartment();
        audioDirector.playUiClick('door');
        return true;
      }

      case 'study_window': {
        if (!worldState.parcelOpened) return false;
        this.callbacks.onExitPointerLock();
        this.callbacks.onFocusWindow();
        store.enterEpilogue();
        this.clearHover();
        return true;
      }

      case 'tea_cup':
      case 'moving_boxes':
      case 'eviction_notice':
      case 'karim_box': {
        store.inspectExtra(entry.inspectableId);
        audioDirector.playUiClick('paper');
        this.callbacks.onExitPointerLock();
        store.setActiveOverlay('inspect_doc', entry.inspectableId);
        return true;
      }

      case 'C1':
      case 'C2':
      case 'C3':
      case 'C4':
      case 'C5':
      case 'C6':
      case 'C7': {
        store.discoverClue(entry.inspectableId);
        audioDirector.playUiClick('paper');
        this.callbacks.onExitPointerLock();
        store.setActiveOverlay('inspect_doc', entry.inspectableId);
        return true;
      }

      default:
        return false;
    }
  }

  public dispose(): void {
    this.clearHover();
    this.interactableMeshes.length = 0;
    this.meshToEntry.clear();
  }
}
