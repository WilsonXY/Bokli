const LOOK_BACK_MS = 1000;

export function trackRequests(arrivals, now = Date.now) {
  const open = new Map();
  const end = (request) => {
    if (open.has(request)) open.get(request).ended = true;
    open.delete(request);
  };

  function serverLog(request, since) {
    if (!arrivals) return "this server's log is not visible here";
    const times = arrivals
      .filter(({ at, method, url }) => method === request.method() && url === request.url().split("#")[0] && at >= since - LOOK_BACK_MS)
      .map(({ at }) => `${at < since ? "" : "+"}${at - since} ms`);
    if (!times.length) return `the server logged no such request, looking from ${LOOK_BACK_MS / 1000} s before its start`;
    return `the server logged this method and address at ${times.join(", ")} from its start`;
  }

  return {
    watch(context) {
      context.on("request", (request) => open.set(request, { since: now() }));
      context.on("response", (response) => { if (open.has(response.request())) open.get(response.request()).status = response.status(); });
      context.on("requestfinished", end);
      context.on("requestfailed", end);
    },
    waiting() {
      const failedAt = now();
      const waiting = [...open];
      return () => waiting.map(([request, { since, status, ended }]) => {
        const known = [status && `status ${status} received`, ended && "ended just after the failure", serverLog(request, since)];
        return `${request.method()} ${request.url()} for ${((failedAt - since) / 1000).toFixed(1)} s: ${known.filter(Boolean).join("; ")}`;
      });
    },
  };
}
