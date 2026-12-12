// One request chain at a time, including manual refreshes during startup.
export function monitorComfy({
  api,
  autoRefresh,
  onConnection,
  onInfo,
  onError,
  deferred = false,
  schedule = setTimeout,
  cancel = clearTimeout,
}) {
  let connected,
    timer,
    stopped = false,
    inFlight = false;
  let haveInfo = false,
    refreshRequested = false,
    dormant = deferred;
  let retries = 0;
  async function check() {
    if (inFlight || stopped) return;
    inFlight = true;
    const force = refreshRequested;
    refreshRequested = false;
    try {
      const status = await api("/canvas-api/status").catch(() => ({
        connected: false,
      }));
      if (stopped) return;
      if (connected !== status.connected) {
        connected = status.connected;
        onConnection(connected);
        haveInfo = false;
      }
      if (connected && (!haveInfo || force || autoRefresh())) {
        const info = await api("/object_info");
        if (!stopped) {
          refreshRequested = false;
          onInfo(info);
          haveInfo = true;
          dormant = false;
        }
      }
    } catch (error) {
      if (!stopped) onError(error);
    } finally {
      inFlight = false;
      if (!stopped) {
        if (haveInfo) retries = 0;
        const delay = dormant || haveInfo || retries++ >= 60 ? 15000 : 350;
        timer = schedule(check, refreshRequested ? 0 : delay);
      }
    }
  }
  check();
  return {
    refresh() {
      dormant = false;
      retries = 0;
      refreshRequested = true;
      cancel(timer);
      check();
    },
    dispose() {
      stopped = true;
      cancel(timer);
    },
  };
}
