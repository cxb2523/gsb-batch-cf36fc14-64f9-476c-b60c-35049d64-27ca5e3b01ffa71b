import { registerSW } from 'virtual:pwa-register';
import { createPwaUpdateController, type PwaUpdateController } from './pwaUpdate';

export interface StudioPwaSubscription {
  controller: PwaUpdateController;
  dispose: () => void;
}

interface StudioPwaCallbacks {
  onUpdateReady: () => void;
  onOfflineReady?: () => void;
  onRegisterError?: (error: unknown) => void;
}

const subscribers = new Set<StudioPwaCallbacks>();
let sharedController: PwaUpdateController | null = null;

/**
 * Registers the VitePWA service worker once as a singleton in prompt-only mode
 * (React StrictMode safe) so background updates or other tabs never call
 * `window.location.reload()` mid-session.
 */
export function registerStudioPwaUpdater(
  callbacks: StudioPwaCallbacks,
): StudioPwaSubscription | null {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }

  subscribers.add(callbacks);

  if (!sharedController) {
    sharedController = createPwaUpdateController(
      {
        onUpdateReady: () => {
          for (const sub of subscribers) {
            sub.onUpdateReady();
          }
        },
        onOfflineReady: () => {
          for (const sub of subscribers) {
            sub.onOfflineReady?.();
          }
        },
        onRegisterError: (error) => {
          for (const sub of subscribers) {
            sub.onRegisterError?.(error);
          }
        },
      },
      registerSW,
      () => {
        window.location.reload();
      },
    );
  } else if (sharedController.isUpdateReady) {
    callbacks.onUpdateReady();
  }

  return {
    controller: sharedController,
    dispose: () => {
      subscribers.delete(callbacks);
    },
  };
}
