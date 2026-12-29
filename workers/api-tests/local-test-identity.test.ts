import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import localTestWorker from "../local-test-identity";

const local = {ACCESS_ISSUER:"https://bokli-local-test.cloudflareaccess.com",APP_VERSION:"local",LOCAL_TEST_JWKS:'{"keys":[]}'};
const ask = async (overrides: Partial<typeof local>) =>
  (await localTestWorker.fetch(new Request("https://synthetic.invalid/api/cloud-v1/identity"), {...env,...local,...overrides})).status;

it.each([
  ["another issuer", {ACCESS_ISSUER:env.ACCESS_ISSUER}],
  ["a released version", {APP_VERSION:"v1.4.0"}],
  ["no generated key", {LOCAL_TEST_JWKS:""}],
])("local test logins refuse to run with %s, so they never open real books", async (_, overrides) => {
  expect(await ask(overrides)).toBe(503);
});
