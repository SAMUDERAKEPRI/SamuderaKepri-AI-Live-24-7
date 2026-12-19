# Security Specification — SamuderaKepri AI Live 24/7

## 1. Data Invariants
1. **Public Read / Admin-Only Write on Broadcast Settings (`settings/ailive`)**:
   - The standalone embedded player (`/`) and vertical preview (`/shorts`) MUST be able to read `settings/ailive` via `get` without authentication so viewers see live ticker/HLS/presenter settings.
   - `list` queries on `settings` are forbidden to prevent collection scraping.
   - Only verified administrators (`isAdmin()`) may create or update `settings/ailive`, and `updatedBy` MUST equal `request.auth.uid`, while `updatedAt` MUST equal `request.time`.
   - `hlsUrl` MUST be empty or a valid `http://` / `https://` URL (`<= 500` chars) to block `javascript:` URI injection.
2. **Admin-Only YouTube Shorts Configuration (`settings/youtube_shorts`)**:
   - Contains channel defaults, auto-publish toggle (`autoPublishEnabled`, `autoPrivacyStatus`, `maxAutoPerDay`), latest-date anti-duplicate filter (`autoOnlyLatestDate`, `autoFilterMode`, `autoMinPublishedDate`), quota limits, and relayer endpoint URL (`uploadApiUrl`). It MUST NEVER store `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, or `YOUTUBE_REFRESH_TOKEN`.
   - Only verified administrators (`isAdmin()`) may `get`, `create`, or `update` `settings/youtube_shorts`. Public unauthenticated reads and `list` queries are forbidden.
   - `uploadApiUrl` MUST be empty or valid `http://`/`https://` (`<= 500` chars); `dailyQuotaLimit` and `maxAutoPerDay` MUST be between `1` and `6`; `autoPrivacyStatus` MUST be `'public'` or `'unlisted'`; `autoFilterMode` MUST be `'today_wib'`, `'after_date'`, or `'newest_only'`; `autoMinPublishedDate` MUST be empty or `YYYY-MM-DD`; `maxDurationSec` MUST be between `15` and `180`; `updatedBy` MUST equal `request.auth.uid`; `updatedAt` MUST equal `request.time`.
3. **Admin-Only YouTube Shorts Upload Records (`youtubeUploads/{newsId}`)**:
   - Tracks per-news upload metadata, status (`Belum Siap`, `Draft`, `Unlisted`, `Private`, `Sudah Tayang`, `Gagal`), vertical resolution (`width < height`, `aspectRatio == '9:16'`), and resulting `youtubeVideoId`.
   - Only verified administrators (`isAdmin()`) may `get`, `list` (with `resource.data.aspectRatio == '9:16'`), `create`, or `update`. Public access and client `delete` are forbidden.
   - Anti-duplicate invariant: once `existing().youtubeVideoId != ''`, `youtubeVideoId` becomes immutable (`incoming().youtubeVideoId == existing().youtubeVideoId`).
   - `uploadedBy` MUST equal `request.auth.uid` on create/update, `newsId` MUST match document ID `{newsId}`, and `uploadedAt` MUST remain immutable after creation.
4. **Admin-Only Daily Quota Tracker (`youtubeDailyQuotas/{dateWib}`)**:
   - Tracks daily upload counts per WIB calendar date (`YYYY-MM-DD`) to enforce YouTube Data API v3 free quota ceilings.
   - Only verified administrators (`isAdmin()`) may `get`, `create`, or `update` their daily quota document (`list` and `delete` are forbidden).
   - `dateWib` MUST match the document ID `{dateWib}` and remain immutable; `updatedBy` MUST equal `request.auth.uid`; `updatedAt` MUST equal `request.time`.
5. **Strict PII & RBAC Isolation (`admins/{adminId}`)**:
   - Contains administrator email addresses (PII). Unauthenticated users and non-admin users MUST NOT read or list `/admins`.
   - Self-registration as admin is strictly forbidden (`allow create` only by existing `isAdmin()` or bootstrapped verified owner email).
6. **Immutable & Strict Field Schemas**:
   - Every write enforces exact required and allowed keys (`hasAll` + `hasOnly`), preventing shadow fields (e.g., `isSuperAdmin: true`) and type/size poisoning.

## 2. The "Dirty Dozen" Attack Payloads
1. Unauthenticated write to `settings/ailive` (`{ mode: "hls", hlsUrl: "https://evil.test/stream.m3u8" }`) -> `PERMISSION_DENIED`.
2. Non-admin authenticated user attempting to read or write `settings/youtube_shorts` -> `PERMISSION_DENIED`.
3. Unverified email matching bootstrapped admin email (`email_verified: false`) writing to `settings/youtube_shorts` or `youtubeUploads/{newsId}` -> `PERMISSION_DENIED`.
4. Admin writing a shadow field (`youtubeClientSecret: "leak"` or `extraField: "x"`) to `settings/youtube_shorts` -> `PERMISSION_DENIED`.
5. Admin injecting `javascript:alert(1)` into `uploadApiUrl` or `youtubeUrl` -> `PERMISSION_DENIED`.
6. Admin bypassing daily quota ceiling by setting `dailyQuotaLimit: 50` (`> 6`) or `maxDurationSec: 999` (`> 180`) -> `PERMISSION_DENIED`.
7. Admin setting `updatedBy` or `uploadedBy` to another UID instead of `request.auth.uid` -> `PERMISSION_DENIED`.
8. Admin spoofing `updatedAt` or `uploadedAt` with a client-side timestamp instead of `request.time` -> `PERMISSION_DENIED`.
9. Admin attempting to overwrite an already-published `youtubeVideoId` in `youtubeUploads/{newsId}` with a new ID -> `PERMISSION_DENIED`.
10. Admin attempting to write landscape dimensions (`width: 1920, height: 1080`) with a non-empty `youtubeVideoId` or `aspectRatio: "16:9"` to `youtubeUploads/{newsId}` -> `PERMISSION_DENIED`.
11. Unauthenticated or non-admin user attempting `list` on `settings` or `youtubeUploads` -> `PERMISSION_DENIED`.
12. Attacker injecting oversized or malformed document ID (`youtubeUploads/a..1500chars` or `youtubeUploads/bad$id`) -> `PERMISSION_DENIED`.
