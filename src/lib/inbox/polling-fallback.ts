export const INBOX_POLL_INTERVAL_MS = 5_000;

export interface InboxPollingController {
  start: () => void;
  handleVisibilityChange: (visible: boolean) => void;
  dispose: () => void;
  isTimerActive: () => boolean;
}

/**
 * Coordinates the 5-second visible-tab fallback poll for the Inbox.
 * Runs the interval timer only while the tab is visible, triggers one
 * immediate refresh when the tab becomes visible again, and cleans up
 * timers on hide or unmount.
 */
export function createInboxPollingController(options: {
  onPoll: () => void;
  isVisible: () => boolean;
  intervalMs?: number;
}): InboxPollingController {
  const intervalMs = options.intervalMs ?? INBOX_POLL_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let wasVisible = options.isVisible();

  const clearTimer = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const ensureTimer = () => {
    if (disposed || timer !== null) return;
    timer = setInterval(() => {
      if (disposed || !options.isVisible()) {
        clearTimer();
        return;
      }
      options.onPoll();
    }, intervalMs);
  };

  return {
    start() {
      if (disposed) return;
      wasVisible = options.isVisible();
      if (wasVisible) {
        ensureTimer();
      }
    },
    handleVisibilityChange(visible: boolean) {
      if (disposed) return;
      if (visible) {
        if (!wasVisible) {
          options.onPoll();
        }
        wasVisible = true;
        ensureTimer();
      } else {
        wasVisible = false;
        clearTimer();
      }
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
    isTimerActive() {
      return timer !== null;
    },
  };
}
