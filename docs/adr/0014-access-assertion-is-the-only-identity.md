# The signed Access assertion is the only identity

Follows [ADR-0007](0007-cloudflare-worker-d1.md). The caller and their role (Operator or Admin) come only from the Cloudflare Access assertion verified by `verifyAccess` (`workers/auth.ts`). Request headers and cookies never set a user or a role. Hiding a control, such as Reopen for the Operator (`src/components/MonthCloseView.tsx`), is presentation only; the Worker enforces the role again on the write.

`workers/local-test-identity.ts` exists for local automated tests (`cloud-local.mjs --test-identity`). It trusts one synthetic issuer with a key the test script generated, refuses any other issuer or `APP_VERSION`, and is never the deployed entry (`workers/index.ts` is).

Staging's browser tests cannot read an emailed PIN, so there two Access service tokens stand for the Operator and the Admin (`ACCESS_TEST_SERVICE_IDS`, `withStagingTestIdentity`). The identity still comes only from the signed assertion, and the Worker refuses to answer at all if that setting appears with a version that does not start with `staging-`.
