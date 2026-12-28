const CLOCK_SLACK_MS = 1000;

export function trackRequests(arrivals, now = Date.now) {
  const open = new Map();
  const arrivalOf = (request) => arrivals.findIndex(({ at, method, url }) =>
    method === request.method() && url === request.url().split("#")[0] && at >= open.get(request).since - CLOCK_SLACK_MS);

  function close(request) {
    if (!open.has(request)) return;
    const index = arrivals ? arrivalOf(request) : -1;
    if (index >= 0) arrivals.splice(index, 1);
    open.delete(request);
  }

  function state(request) {
    const { status } = open.get(request);
    if (status) return `answered ${status}, but the answer never finished`;
    if (!arrivals) return "this server's log is not visible here";
    return arrivalOf(request) >= 0 ? "the server received it and has not answered" : "the server never received it";
  }

  return {
    watch(context) {
      context.on("request", (request) => open.set(request, { since: now() }));
      context.on("response", (response) => { if (open.has(response.request())) open.get(response.request()).status = response.status(); });
      context.on("requestfinished", close);
      context.on("requestfailed", close);
    },
    waiting: () => [...open].map(([request, { since }]) =>
      `${request.method()} ${request.url()} for ${((now() - since) / 1000).toFixed(1)} s: ${state(request)}`),
  };
}
