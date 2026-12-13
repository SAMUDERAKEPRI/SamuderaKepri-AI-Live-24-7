# Security Specification — SamuderaKepri AI Live 24/7

## 1. Data Invariants
1. **Public Read / Admin-Only Write on Broadcast Settings (`settings/ailive`)**:
   - The standalone embedded player (`/`) MUST be able to read `settings/ailive` via `get` without authentication so WordPress iframe viewers see live ticker/HLS/presenter settings.
   - `list` queries on `settings` are forbidden to prevent collection scraping.
   - Only verified administrators (`isAdmin()`) may create or update `settings/ailive`, and `updatedBy` MUST equal `request.auth.uid`, while `updatedAt` MUST equal `request.time`.
   - `hlsUrl` MUST be empty or a valid `http://` / `https://` URL (`<= 500` chars) to block `javascript:` URI injection.
2. **Strict PII & RBAC Isolation (`admins/{adminId}`)**:
   - Contains administrator email addresses (PII). Unauthenticated users and non-admin users MUST NOT read or list `/admins`.
   - Self-registration as admin is strictly forbidden (`allow create` only by existing `isAdmin()` or bootstrapped verified owner email).
3. **Immutable & Strict Field Schemas**:
   - Every write enforces exact required and allowed keys (`hasAll` + `hasOnly`), preventing shadow fields (e.g., `isSuperAdmin: true`) and type/size poisoning.

## 2. The "Dirty Dozen" Attack Payloads
1. Unauthenticated write to `settings/ailive` (`{ mode: "hls", hlsUrl: "https://evil.test/stream.m3u8" }`) -> `PERMISSION_DENIED`.
2. Non-admin authenticated user attempting to update `settings/ailive` -> `PERMISSION_DENIED`.
3. Unverified email matching bootstrapped admin email (`email_verified: false`) writing to `settings/ailive` -> `PERMISSION_DENIED`.
4. Admin writing a shadow field (`isVerified: true` or `extraField: "x"`) to `settings/ailive` -> `PERMISSION_DENIED`.
5. Admin injecting `javascript:alert(1)` into `hlsUrl` -> `PERMISSION_DENIED`.
6. Admin injecting a 10KB string into `tickerText` (`> 500` chars) -> `PERMISSION_DENIED`.
7. Admin setting `updatedBy` to another UID (`"other-uid"`) instead of `request.auth.uid` -> `PERMISSION_DENIED`.
8. Admin spoofing `updatedAt` with a client-side timestamp instead of `request.time` -> `PERMISSION_DENIED`.
9. Unauthenticated or non-admin user attempting `list` on `settings` -> `PERMISSION_DENIED`.
10. Non-admin authenticated user attempting `get` or `list` on `admins` (PII leak test) -> `PERMISSION_DENIED`.
11. Non-admin authenticated user attempting `create` on `admins/{theirUid}` (privilege escalation) -> `PERMISSION_DENIED`.
12. Attacker injecting oversized or malformed document ID (`settings/a..1500chars` or `settings/bad$id`) -> `PERMISSION_DENIED`.
