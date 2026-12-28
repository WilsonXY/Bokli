const CLOCK_SLACK_MS = 1000;

export function trackRequests(arrivals, now = Date.now) {
  const seen = new Map();
  const end = (request) => { if (seen.has(request)) seen.get(request).ended = now(); };

  function takeArrival(unclaimed, request, { since, ended = Infinity }) {
    const [nearest] = unclaimed.filter(({ at, method, url }) =>
      method === request.method() && url === request.url().split("#")[0] && at >= since - CLOCK_SLACK_MS && at <= ended)
      .sort((a, b) => Math.abs(a.at - since) - Math.abs(b.at - since));
    if (nearest) unclaimed.splice(unclaimed.indexOf(nearest), 1);
    return Boolean(nearest);
  }

  function state({ ended, status }, arrived) {
    if (ended) return "it ended just after the failure";
    if (status) return `answered ${status}, but the answer never finished`;
    if (!arrivals) return "this server's log is not visible here";
    return arrived ? "the server received it and has not answered" : "the server never received it";
  }

  return {
    watch(context) {
      context.on("request", (request) => seen.set(request, { since: now() }));
      context.on("response", (response) => { if (seen.has(response.request())) seen.get(response.request()).status = response.status(); });
      context.on("requestfinished", end);
      context.on("requestfailed", end);
    },
    waiting() {
      const failedAt = now();
      const waiting = new Set([...seen.keys()].filter((request) => !seen.get(request).ended));
      return () => {
        const unclaimed = [...(arrivals ?? [])];
        const answeredFirst = [...seen].sort(([, a], [, b]) => !a.status - !b.status);
        const arrived = new Set(answeredFirst.filter(([request, entry]) => takeArrival(unclaimed, request, entry)).map(([request]) => request));
        return [...waiting].map((request) => {
          const entry = seen.get(request);
          return `${request.method()} ${request.url()} for ${((failedAt - entry.since) / 1000).toFixed(1)} s: ${state(entry, arrived.has(request))}`;
        });
      };
    },
  };
}
