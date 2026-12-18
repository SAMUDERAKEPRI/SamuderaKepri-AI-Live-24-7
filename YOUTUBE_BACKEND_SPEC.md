# Spesifikasi Backend Relayer YouTube Shorts — SamuderaKepri AI Live 24/7

Dokumen ini menjelaskan kontrak API antara panel Admin `SamuderaKepri AI Live 24/7` (di Firebase Hosting Spark) dan server relayer Node.js di Hostinger (`https://api.samuderakepri.co.id`) untuk mengunggah video vertikal **9:16** ke channel YouTube **`@samuderakepriTV`**.

> **Aturan Keamanan Wajib:** Seluruh kredensial OAuth YouTube (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`) hanya disimpan di file `.env` server Hostinger dan **dilarang keras** ditaruh di kode frontend atau variabel `VITE_*`.

---

## 1. Variabel Lingkungan Server Hostinger (`.env`)

```env
PORT=3001
FIREBASE_PROJECT_ID=com-samuderakepri
ADMIN_BOOTSTRAP_EMAIL=ronnypaslan@gmail.com

# Kredensial OAuth 2.0 YouTube Data API v3 (RAHASIA - HANYA DI SERVER)
YOUTUBE_CLIENT_ID=your_google_oauth_client_id.apps.googleusercontent.com
YOUTUBE_CLIENT_SECRET=your_google_oauth_client_secret
YOUTUBE_REFRESH_TOKEN=your_youtube_offline_refresh_token
YOUTUBE_PLAYLIST_ID=PLxxxxxxxxxxxxxxxxxxxxxxxx

# Batasan keamanan CORS (pisahkan dengan koma)
ALLOWED_ORIGINS=https://com-samuderakepri.web.app,https://samuderakepri-ailive.web.app,https://samuderakepri.net
```

---

## 2. Autentikasi & Otorisasi Request

Setiap request ke `/api/youtube/status` maupun `/api/youtube/upload` **wajib** menyertakan header:

```http
Authorization: Bearer <Firebase_ID_Token>
```

Backend harus:
1. Memverifikasi `<Firebase_ID_Token>` menggunakan `firebase-admin` (`admin.auth().verifyIdToken(token)`).
2. Memastikan `decoded.email_verified === true` serta salah satu kondisi terpenuhi:
   - `decoded.email === process.env.ADMIN_BOOTSTRAP_EMAIL` (`ronnypaslan@gmail.com`), **atau**
   - Dokumen Firestore `admins/{decoded.uid}` ada dengan `role === 'admin'`.
3. Jika gagal, kembalikan HTTP `401` (token tidak valid/kedaluwarsa) atau `403` (bukan admin).

---

## 3. Endpoint 1: Health / Status Check

Digunakan oleh tombol **"Cek Koneksi Backend"** pada tab `⚙️ Pengaturan Shorts` tanpa mengunggah video dan tanpa memakan kuota YouTube upload.

- **Method & URL:** `GET /api/youtube/status`
- **Headers:** `Authorization: Bearer <idToken>`

### Contoh Respons Sukses (`200 OK`)

```json
{
  "ok": true,
  "channelHandle": "@samuderakepriTV",
  "oauthReady": true,
  "message": "Koneksi backend relayer aktif dan kredensial YouTube siap digunakan (@samuderakepriTV)."
}
```

### Contoh Respons Gagal (`401` / `403` / `503`)

```json
{
  "ok": false,
  "error": "OAUTH_NOT_CONFIGURED",
  "message": "Token OAuth YouTube di server belum dikonfigurasi atau sudah kedaluwarsa."
}
```

---

## 4. Endpoint 2: Upload Video YouTube Shorts (9:16)

Digunakan oleh tombol **"Kirim ke YouTube Shorts"** pada tab `📱 YouTube Shorts 9:16 (Vertikal)`.

- **Method & URL:** `POST /api/youtube/upload`
- **Content-Type:** `multipart/form-data`
- **Headers:** `Authorization: Bearer <idToken>`

### Daftar Field `FormData` yang Dikirim Frontend

| Field | Tipe | Wajib | Keterangan |
| --- | --- | --- | --- |
| `video` | File (`video/mp4` / `video/webm`) | Ya | File video vertikal 9:16 hasil render |
| `newsId` | string | Ya | ID berita (doc ID `youtubeUploads/{newsId}`) |
| `title` | string | Ya | Judul YouTube Shorts (maks. 100 karakter) |
| `description` | string | Ya | Ringkasan berita + link resmi + credit footer |
| `tags` | string | Tidak | Daftar tag dipisahkan koma (maks. 500 karakter) |
| `hashtags` | string | Tidak | Hashtags Shorts (misal `#Shorts #LiveAIBerita ...`) |
| `privacyStatus` | `'private' \| 'unlisted' \| 'public'` | Ya | Visibilitas upload (default `'unlisted'`) |
| `containsSyntheticMedia` | `'true' \| 'false'` | Ya | Penanda transparansi konten AI YouTube |
| `playlistName` | string | Tidak | Nama playlist target (default `'Live AI Berita'`) |
| `playlistId` | string | Tidak | ID playlist YouTube opsional (fallback ke `YOUTUBE_PLAYLIST_ID`) |
| `sourceUrl` | string | Tidak | URL berita asli di `samuderakepri.co.id` |
| `aspectRatio` | `'9:16'` | Ya | Penanda tegas mode vertikal |
| `width` | string (integer) | Ya | Lebar video dalam piksel (contoh `'1080'`) |
| `height` | string (integer) | Ya | Tinggi video dalam piksel (contoh `'1920'`) |
| `durationSec` | string (number) | Ya | Durasi video dalam detik |

### Validasi Server-Side (Anti-Tercampur TV 16:9)

Sebelum memanggil `youtube.videos.insert`:
1. Pastikan `aspectRatio === '9:16'` dan `Number(height) > Number(width)`.
2. Disarankan menjalankan `ffprobe` pada file sementara di server untuk memastikan dimensi asli file video benar-benar `height > width` dan durasi `<= 180` detik.
3. Jika video ternyata Landscape (`width >= height`) atau terlalu panjang, **tolak dengan HTTP `400`** sebelum menyentuh kuota YouTube API.
4. Gabungkan `description` + `hashtags` bila diperlukan, pecah `tags` berdasarkan koma, dan kirim flag `status.containsSyntheticMedia = (containsSyntheticMedia === 'true')`.
5. Setelah `videos.insert` mengembalikan `videoId`, jika `playlistId` (atau `process.env.YOUTUBE_PLAYLIST_ID`) tersedia, masukkan video ke playlist via `youtube.playlistItems.insert`.
6. Hapus file video sementara dari disk server (`fs.unlink`) di blok `finally`.

### Contoh Respons Sukses (`200 OK`)

Frontend mengharapkan JSON dengan `ok: true`, `youtubeVideoId`, dan `youtubeUrl`:

```json
{
  "ok": true,
  "youtubeVideoId": "AbCdEfGhIjk",
  "youtubeUrl": "https://youtube.com/shorts/AbCdEfGhIjk"
}
```

### Contoh Respons Error (`400` / `401` / `429` / `500`)

```json
{
  "ok": false,
  "error": "INVALID_ASPECT_RATIO",
  "message": "Video ditolak server karena bukan format vertikal 9:16 (terdeteksi 1920x1080)."
}
```

```json
{
  "ok": false,
  "error": "YOUTUBE_QUOTA_EXCEEDED",
  "message": "Kuota harian YouTube Data API v3 telah habis. Silakan coba lagi besok."
}
```
