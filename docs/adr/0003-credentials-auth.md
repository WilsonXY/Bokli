# Credentials auth with seeded family logins

Status: Superseded by [ADR-0007](0007-cloudflare-worker-d1.md) (laptop retired 2026-11-01)

We have only mom and admin, no email infra, and need long-lived phone sessions on a private host, so we will use Auth.js credentials with bcrypt hashes, two seeded users, 30-day sessions, no self-register, and manual CLI password reset, instead of OAuth or magic links.
