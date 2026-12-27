const pollInterval = 15000;

// One request chain at a time, including manual refreshes during startup.
export function monitorComfy({
  api,
  autoRefresh = () => true,
  shouldAutoRefresh = autoRefresh,
  shouldPause = () => false,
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
  let lastText, lastInfo, checkedAt, download;
  let retries = 0;

  // Image tools and manual refreshes share the monitor's download and cache.
  function loadInfo(force = false) {
    if (stopped) return;
    if (download) {
      if (force) refreshRequested = true;
      return download;
    }
    download = api("/object_info", { rawText: true })
      .then((payload) => {
        if (stopped) return;
        const raw = typeof payload === "string";
        if (
          !haveInfo ||
          force ||
          refreshRequested ||
          !raw ||
          payload !== lastText
        ) {
          const info = raw ? JSON.parse(payload) : payload;
          onInfo(info);
          lastText = raw ? payload : undefined;
          lastInfo = info;
        }
        checkedAt = Date.now();
        refreshRequested = false;
        haveInfo = true;
        dormant = false;
        return lastInfo;
      })
      .finally(() => {
        download = undefined;
      });
    return download;
  }

  async function check() {
    if (inFlight || stopped) return;
    if (!refreshRequested && shouldPause()) {
      timer = schedule(check, pollInterval);
      return;
    }
    inFlight = true;
    const force = refreshRequested;
    refreshRequested = false;
    try {
      const status = await api("/canvas-api/status").catch(() => ({
        connected: false,
      }));
      if (stopped || (!force && !refreshRequested && shouldPause())) return;
      if (connected !== status.connected) {
        connected = status.connected;
        onConnection(connected);
        haveInfo = false;
      }
      if (
        connected &&
        (force || refreshRequested || !haveInfo || shouldAutoRefresh())
      )
        await loadInfo(force);
    } catch (error) {
      if (!stopped) onError(error);
    } finally {
      inFlight = false;
      if (!stopped) {
        if (haveInfo) retries = 0;
        const delay =
          dormant || haveInfo || retries++ >= 60 ? pollInterval : 350;
        timer = schedule(check, refreshRequested ? 0 : delay);
      }
    }
  }
  check();
  return {
    loadInfo,
    isFresh(info) {
      return (
        haveInfo && info === lastInfo && Date.now() - checkedAt < pollInterval
      );
    },
    resume() {
      cancel(timer);
      check();
    },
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
