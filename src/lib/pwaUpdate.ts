export interface PwaSessionGuardState {
  status: string;
  isRecording: boolean;
  isFlasherOpen: boolean;
}

export interface PwaRegisterCallbacks {
  immediate?: boolean;
  onNeedReload?: () => void;
  onNeedRefresh?: () => void;
  onOfflineReady?: () => void;
  onRegisterError?: (error: unknown) => void;
}

export interface PwaUpdateControllerOptions {
  /**
   * Maximum wait (ms) for Workbox's `controlling -> onNeedReload` event after
   * `applyUpdate()` calls `updateServiceWorker(true)`. Handles tabs that started
   * uncontrolled (`workbox-window` `isUpdate === false`) or waiting SWs that
   * activated concurrently so the user is never stranded after disconnecting.
   */
  fallbackReloadMs?: number;
}

export interface PwaUpdateController {
  readonly isUpdateReady: boolean;
  readonly isApplying: boolean;
  applyUpdate: (onBeforeReload?: () => Promise<void> | void) => Promise<boolean>;
  dismiss: () => void;
}

export type RegisterSwFn = (
  options?: PwaRegisterCallbacks,
) => (reloadPage?: boolean) => Promise<void>;

/**
 * True whenever reloading the page would disrupt live hardware I/O, recording,
 * or firmware flashing.
 */
export function isHardwareSessionBusy(state: PwaSessionGuardState): boolean {
  return (
    state.status === 'connected' ||
    state.status === 'connecting' ||
    state.status === 'released_for_flash' ||
    state.isRecording ||
    state.isFlasherOpen
  );
}

/**
 * Creates a prompt-only PWA updater controller.
 *
 * Unlike `registerType: 'autoUpdate'` (or default prompt mode without
 * `onNeedReload`), this NEVER triggers an automatic `window.location.reload()`
 * when a newly deployed service worker activates or takes control via another
 * tab — protecting live Web Serial ports from abrupt mid-session disconnects.
 * Reloads happen ONLY after an explicit user-triggered `applyUpdate()`.
 */
export function createPwaUpdateController(
  callbacks: {
    onUpdateReady: () => void;
    onOfflineReady?: () => void;
    onRegisterError?: (error: unknown) => void;
  },
  registerFn: RegisterSwFn,
  reloadPage: () => void = () => {},
  options?: PwaUpdateControllerOptions,
): PwaUpdateController {
  const fallbackReloadMs = options?.fallbackReloadMs ?? 1500;
  let updateReady = false;
  let alreadyControlled = false;
  let userRequestedReload = false;
  let reloadTriggered = false;
  let applying = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  function triggerReloadOnce(): void {
    if (reloadTriggered) return;
    reloadTriggered = true;
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    reloadPage();
  }

  const updateServiceWorker = registerFn({
    immediate: false,
    onNeedRefresh() {
      updateReady = true;
      callbacks.onUpdateReady();
    },
    onNeedReload() {
      // Workbox fires `controlling` on ALL open tabs when any tab triggers
      // skipWaiting. Only reload if THIS tab explicitly invoked applyUpdate().
      if (userRequestedReload) {
        triggerReloadOnce();
        return;
      }
      alreadyControlled = true;
      updateReady = true;
      callbacks.onUpdateReady();
    },
    onOfflineReady() {
      callbacks.onOfflineReady?.();
    },
    onRegisterError(error) {
      callbacks.onRegisterError?.(error);
    },
  });

  return {
    get isUpdateReady() {
      return updateReady;
    },
    get isApplying() {
      return applying;
    },
    async applyUpdate(onBeforeReload?: () => Promise<void> | void): Promise<boolean> {
      if (!updateReady || applying || reloadTriggered) return false;
      applying = true;
      if (onBeforeReload) {
        try {
          await onBeforeReload();
        } catch {
          // Proceed with user-requested reload even if port cleanup throws
        }
      }
      userRequestedReload = true;
      if (alreadyControlled) {
        triggerReloadOnce();
        return true;
      }
      try {
        await updateServiceWorker(true);
        // `updateServiceWorker` only queues `messageSkipWaiting()`; keep `applying = true`
        // so double-clicks cannot re-run cleanup and guarantee reload if `isUpdate === false`.
        if (!reloadTriggered && fallbackReloadMs >= 0) {
          fallbackTimer = setTimeout(() => {
            triggerReloadOnce();
          }, fallbackReloadMs);
        }
        return true;
      } catch (err) {
        if (!reloadTriggered) {
          userRequestedReload = false;
          applying = false;
        }
        callbacks.onRegisterError?.(err);
        return false;
      }
    },
    dismiss() {
      updateReady = false;
    },
  };
}
