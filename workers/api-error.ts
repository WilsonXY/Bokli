import type { ApiErrorCode } from "../src/lib/cloud-contract";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: ApiErrorCode) { super(code); }
}
