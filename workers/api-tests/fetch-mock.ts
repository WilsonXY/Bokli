interface Mock { url: string; method: string; status: number; body: string; headers?: Record<string, string> }
const realFetch = globalThis.fetch;
const pending: Mock[] = [];
let active = false, netConnect = true;

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  if (!active) return realFetch(input, init);
  const { url, method } = new Request(input, init);
  const n = pending.findIndex(mock => mock.url === url && mock.method === method);
  if (n >= 0) {
    const [{ body, status, headers }] = pending.splice(n, 1);
    return new Response(body, { status, headers });
  }
  if (netConnect) return realFetch(input, init);
  throw new TypeError(`Unexpected ${method} ${url} in a test`);
};

export const fetchMock = {
  activate() { active = true; },
  deactivate() { active = false; },
  disableNetConnect() { netConnect = false; },
  get: (origin: string) => ({
    intercept: ({ method, path }: { method: string; path: string }) => ({
      reply(status: number, body: string, options?: { headers: Record<string, string> }) {
        pending.push({ url: origin + path, method, status, body, headers: options?.headers });
      },
    }),
  }),
  assertNoPendingInterceptors() {
    if (pending.length) throw new Error(`Never requested: ${pending.map(mock => `${mock.method} ${mock.url}`).join(", ")}`);
  },
};
