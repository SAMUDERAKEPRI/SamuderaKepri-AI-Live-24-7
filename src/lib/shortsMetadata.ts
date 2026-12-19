import { PlaylistItem } from '../types/broadcast';
import {
  SHORTS_LIMITS,
  ShortsEditableMetadata,
  VideoFileInspection,
  YouTubePrivacyStatus,
  YouTubeShortsSettings,
} from '../types/shorts';

export function getTodayWibDateKey(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

export function parsePublishedTimestamp(raw: string | undefined): number {
  if (!raw || !raw.trim()) return 0;
  const trimmed = raw.trim();
  // WordPress date_gmt returns ISO strings without timezone suffix (e.g. "2026-12-18T05:57:52")
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized = hasTimezone
    ? trimmed
    : trimmed.includes('T')
    ? `${trimmed}Z`
    : trimmed.includes(' ')
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const parsed = Date.parse(normalized);
  if (Number.isFinite(parsed)) return parsed;
  const fallback = Date.parse(trimmed);
  return Number.isFinite(fallback) ? fallback : 0;
}

export function getWibDateKeyFromPublishedAt(raw: string | undefined): string {
  const ts = parsePublishedTimestamp(raw);
  if (!ts) return '';
  return getTodayWibDateKey(new Date(ts));
}

export function formatShortWibDateLabel(dateKey: string): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '-';
  const parsed = new Date(`${dateKey}T12:00:00+07:00`);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

export type AutoItemSkipReason =
  | 'eligible'
  | 'already_uploaded'
  | 'duplicate_source_url'
  | 'no_audio'
  | 'older_than_cutoff'
  | 'not_today_wib'
  | 'not_newest_item';

export interface AutoPublishEligibilityItem {
  item: PlaylistItem;
  originalIndex: number;
  docId: string;
  publishedDayWib: string;
  publishedTs: number;
  reason: AutoItemSkipReason;
}

export interface AutoPublishEligibilitySummary {
  todayWib: string;
  effectiveCutoffDate: string;
  latestDateInFeed: string;
  newestDocId: string | null;
  activeRuleLabel: string;
  eligibleItems: AutoPublishEligibilityItem[];
  skippedOldItems: AutoPublishEligibilityItem[];
  skippedUploadedItems: AutoPublishEligibilityItem[];
  skippedNoAudioItems: AutoPublishEligibilityItem[];
  byDocId: Record<string, AutoPublishEligibilityItem>;
}

function toCleanDocIdForMatch(rawId: string | number): string {
  const cleaned = String(rawId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || 'news_item';
}

function normalizeArticleLink(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/\/+$/, '').toLowerCase();
}

export function evaluateAutoPublishEligibility(
  items: PlaylistItem[],
  uploadsMap: Record<string, { youtubeVideoId?: string; sourceUrl?: string }>,
  settings: Pick<
    YouTubeShortsSettings,
    'autoOnlyLatestDate' | 'autoFilterMode' | 'autoMinPublishedDate'
  >,
  todayWib: string = getTodayWibDateKey()
): AutoPublishEligibilitySummary {
  const uploadedUrls = new Set<string>();
  Object.values(uploadsMap).forEach((rec) => {
    if (rec?.youtubeVideoId && rec.sourceUrl) {
      const normalized = normalizeArticleLink(rec.sourceUrl);
      if (normalized) uploadedUrls.add(normalized);
    }
  });

  const enriched = items.map((item, originalIndex) => {
    const docId = toCleanDocIdForMatch(item.id);
    const publishedTs = parsePublishedTimestamp(item.publishedAt);
    const publishedDayWib = getWibDateKeyFromPublishedAt(item.publishedAt);
    return {
      item,
      originalIndex,
      docId,
      publishedTs,
      publishedDayWib,
    };
  });

  // Sort copy newest-first to identify the latest article and latest date in feed
  const sortedNewestFirst = [...enriched].sort((a, b) => {
    if (b.publishedTs !== a.publishedTs) return b.publishedTs - a.publishedTs;
    return Number(b.item.id || 0) - Number(a.item.id || 0);
  });

  const newestEntry = sortedNewestFirst[0] ?? null;
  const newestDocId = newestEntry?.docId ?? null;
  const latestDateInFeed = newestEntry?.publishedDayWib || '';

  const effectiveCutoffDate =
    settings.autoFilterMode === 'after_date' &&
    SHORTS_LIMITS.datePattern.test(settings.autoMinPublishedDate.trim()) &&
    settings.autoMinPublishedDate.trim().length === 10
      ? settings.autoMinPublishedDate.trim()
      : todayWib;

  let activeRuleLabel = 'Semua berita yang belum tayang';
  if (settings.autoOnlyLatestDate) {
    if (settings.autoFilterMode === 'today_wib') {
      activeRuleLabel = `Hanya berita hari ini (${formatShortWibDateLabel(todayWib)} WIB)`;
    } else if (settings.autoFilterMode === 'after_date') {
      activeRuleLabel = `Mulai tanggal ${formatShortWibDateLabel(effectiveCutoffDate)} WIB`;
    } else {
      activeRuleLabel = 'Hanya 1 berita paling baru';
    }
  }

  const eligibleItems: AutoPublishEligibilityItem[] = [];
  const skippedOldItems: AutoPublishEligibilityItem[] = [];
  const skippedUploadedItems: AutoPublishEligibilityItem[] = [];
  const skippedNoAudioItems: AutoPublishEligibilityItem[] = [];
  const byDocId: Record<string, AutoPublishEligibilityItem> = {};

  for (const entry of sortedNewestFirst) {
    const rec = uploadsMap[entry.docId];
    const linkNorm = normalizeArticleLink(entry.item.link);
    let reason: AutoItemSkipReason = 'eligible';

    if (rec?.youtubeVideoId) {
      reason = 'already_uploaded';
    } else if (linkNorm && uploadedUrls.has(linkNorm)) {
      reason = 'duplicate_source_url';
    } else if (settings.autoOnlyLatestDate) {
      if (settings.autoFilterMode === 'today_wib') {
        if (!entry.publishedDayWib || entry.publishedDayWib !== todayWib) {
          reason = 'not_today_wib';
        }
      } else if (settings.autoFilterMode === 'after_date') {
        if (!entry.publishedDayWib || entry.publishedDayWib < effectiveCutoffDate) {
          reason = 'older_than_cutoff';
        }
      } else if (settings.autoFilterMode === 'newest_only') {
        if (entry.docId !== newestDocId) {
          reason = 'not_newest_item';
        }
      }
    }

    if (reason === 'eligible' && !entry.item.audioUrl?.trim()) {
      reason = 'no_audio';
    }

    const evaluated: AutoPublishEligibilityItem = {
      ...entry,
      reason,
    };
    byDocId[entry.docId] = evaluated;

    if (reason === 'eligible') {
      eligibleItems.push(evaluated);
    } else if (reason === 'already_uploaded' || reason === 'duplicate_source_url') {
      skippedUploadedItems.push(evaluated);
    } else if (reason === 'no_audio') {
      skippedNoAudioItems.push(evaluated);
    } else {
      skippedOldItems.push(evaluated);
    }
  }

  return {
    todayWib,
    effectiveCutoffDate,
    latestDateInFeed,
    newestDocId,
    activeRuleLabel,
    eligibleItems,
    skippedOldItems,
    skippedUploadedItems,
    skippedNoAudioItems,
    byDocId,
  };
}

function cleanDateline(text: string): string {
  return text
    .replace(/^[A-ZÀ-ÿ0-9.\-\s]{2,40},\s*(?:WWW\.)?SAMUDERAKEPRI\.CO\.ID\s*[—–\-:]+\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateAtWordBoundary(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced).trim();
}

function extractTopicKeywords(item: PlaylistItem): string[] {
  const stopWords = new Set([
    'yang',
    'dan',
    'di',
    'ke',
    'dari',
    'untuk',
    'pada',
    'dengan',
    'dalam',
    'atau',
    'oleh',
    'agar',
    'saat',
    'hingga',
    'tetap',
    'terus',
    'akan',
    'telah',
    'juga',
    'serta',
    'kota',
    'kabupaten',
    'provinsi',
    'tahun',
    'hari',
    'ini',
    'para',
    'atas',
    'tidak',
    'bisa',
    'sebut',
    'minta',
    'gelar',
    'gelar',
    'bahas',
  ]);

  const rawWords = `${item.category} ${item.title}`
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 4 && !stopWords.has(w.toLowerCase()));

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const w of rawWords) {
    const key = w.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(w);
    }
    if (unique.length >= 6) break;
  }
  return unique;
}

export function generateShortsMetadata(
  item: PlaylistItem,
  settings: YouTubeShortsSettings
): ShortsEditableMetadata {
  const cleanTitle = cleanDateline(item.title);
  const titlePrefix = item.category ? `${item.category}: ` : '';
  const candidateTitle =
    cleanTitle.length + titlePrefix.length <= SHORTS_LIMITS.titleMaxLength
      ? `${titlePrefix}${cleanTitle}`
      : cleanTitle;
  const title = truncateAtWordBoundary(candidateTitle, SHORTS_LIMITS.titleMaxLength);

  // Build 30-45s natural narration (~75-95 words)
  const rawScript = cleanDateline(item.script || '');
  let narration = rawScript;
  if (!narration || narration.split(/\s+/).length < 22) {
    narration = `Pemirsa SamuderaKepri TV, kabar terkini dari kanal ${item.category}. ${cleanTitle}. Simak informasi lengkapnya hanya di portal resmi samuderakepri.co.id. Tetap ikuti siaran berita Kepulauan Riau bersama kami.`;
  } else {
    // Ensure snappy 30-45s Shorts pacing (max ~95 words)
    const words = narration.split(/\s+/);
    if (words.length > 95) {
      narration = `${words.slice(0, 88).join(' ').replace(/[,;:\s]+$/, '')}. Simak selengkapnya di SamuderaKepri TV.`;
    }
  }

  // Build 2-3 sentence summary from script/title
  const sentences = narration
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 10);
  const bodySentences = sentences.slice(0, 3).join(' ');
  const footer = settings.descriptionFooter.trim();
  const sourceLine = item.link ? `Baca berita lengkap: ${item.link}` : '';

  const descriptionParts = [
    bodySentences || cleanTitle,
    sourceLine,
    footer,
  ].filter(Boolean);
  const description = descriptionParts
    .join('\n\n')
    .slice(0, SHORTS_LIMITS.descriptionMaxLength);

  // Combine topic tags + defaultTags within 500 chars
  const topicKeywords = extractTopicKeywords(item);
  const defaultTagItems = settings.defaultTags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const mergedTags: string[] = [];
  const seenTag = new Set<string>();
  for (const tag of [item.category, ...topicKeywords, ...defaultTagItems]) {
    const cleanTag = tag.trim();
    if (!cleanTag) continue;
    const lower = cleanTag.toLowerCase();
    if (!seenTag.has(lower)) {
      seenTag.add(lower);
      const nextStr = [...mergedTags, cleanTag].join(', ');
      if (nextStr.length <= SHORTS_LIMITS.tagsMaxLength) {
        mergedTags.push(cleanTag);
      }
    }
  }
  const tags = mergedTags.join(', ');

  // Combine defaultHashtags + 2-3 topic hashtags
  const baseHashtags = settings.defaultHashtags
    .split(/\s+/)
    .map((h) => h.trim())
    .filter((h) => h.startsWith('#'));

  const extraHashtags = [item.category, ...topicKeywords]
    .map((w) => `#${w.replace(/[^a-zA-Z0-9]/g, '')}`)
    .filter((h) => h.length >= 4 && h.length <= 28);

  const mergedHashtags: string[] = [];
  const seenHash = new Set<string>();
  let extraCount = 0;
  for (const h of [...baseHashtags, ...extraHashtags]) {
    const lower = h.toLowerCase();
    if (!seenHash.has(lower)) {
      const isBase = baseHashtags.includes(h);
      if (!isBase && extraCount >= 3) continue;
      if (!isBase) extraCount += 1;
      seenHash.add(lower);
      const candidate = [...mergedHashtags, h].join(' ');
      if (candidate.length <= SHORTS_LIMITS.hashtagsMaxLength) {
        mergedHashtags.push(h);
      }
    }
  }

  return {
    title,
    narration: narration.slice(0, SHORTS_LIMITS.narrationMaxLength),
    description,
    tags,
    hashtags: mergedHashtags.join(' '),
    playlistName: (settings.playlistName || 'Live AI Berita').slice(
      0,
      SHORTS_LIMITS.playlistNameMaxLength
    ),
  };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function formatAspectRatioLabel(width: number, height: number): string {
  if (!width || !height) return '-';
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) < 0.03) return '9:16';
  if (Math.abs(ratio - 16 / 9) < 0.03) return '16:9';
  if (Math.abs(ratio - 1) < 0.03) return '1:1';
  const divisor = gcd(width, height);
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

export async function inspectShortsVideoFile(
  file: File,
  maxDurationSec: number,
  knownDurationSec?: number
): Promise<VideoFileInspection> {
  const objectUrl = URL.createObjectURL(file);

  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;

    let settled = false;

    const cleanup = () => {
      video.onloadedmetadata = null;
      video.ontimeupdate = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    };

    const finalize = (width: number, height: number, rawDuration: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      cleanup();

      const resolvedDuration =
        Number.isFinite(rawDuration) && rawDuration > 0
          ? rawDuration
          : typeof knownDurationSec === 'number' && Number.isFinite(knownDurationSec) && knownDurationSec > 0
          ? knownDurationSec
          : 0;

      const isLandscapeOrSquare = width <= 0 || height <= 0 || width >= height;
      const isVertical = width > 0 && height > width;
      const isWithinDuration = resolvedDuration > 0 && resolvedDuration <= maxDurationSec;
      const blockingReasons: string[] = [];

      if (isLandscapeOrSquare) {
        blockingReasons.push(
          `Video terdeteksi Landscape (${width}x${height}) untuk TV 16:9. Khusus YouTube Shorts wajib Vertikal (9:16).`
        );
      }
      if (resolvedDuration <= 0) {
        blockingReasons.push('Durasi video tidak terbaca atau bernilai 0 detik.');
      } else if (!isWithinDuration) {
        blockingReasons.push(
          `Durasi video (${resolvedDuration.toFixed(1)} detik) melebihi batas maksimal ${maxDurationSec} detik di Pengaturan Shorts.`
        );
      }

      resolve({
        file,
        objectUrl,
        width,
        height,
        durationSec: resolvedDuration,
        sizeBytes: file.size,
        aspectRatioLabel: formatAspectRatioLabel(width, height),
        isVertical,
        isLandscapeOrSquare,
        isWithinDuration,
        isValidShorts: isVertical && isWithinDuration,
        blockingReasons,
      });
    };

    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Gagal membaca metadata video (waktu habis). Pastikan format MP4/WebM valid.'));
    }, 9000);

    video.onloadedmetadata = () => {
      const width = Number(video.videoWidth || 0);
      const height = Number(video.videoHeight || 0);
      const dur = video.duration;

      if (Number.isFinite(dur) && dur > 0) {
        finalize(width, height, dur);
        return;
      }

      if (typeof knownDurationSec === 'number' && Number.isFinite(knownDurationSec) && knownDurationSec > 0) {
        finalize(width, height, knownDurationSec);
        return;
      }

      // Chrome MediaRecorder WebM files often report duration === Infinity until seeked
      const resolveAfterSeek = () => {
        const probed = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        finalize(width, height, probed);
      };

      video.ontimeupdate = () => {
        video.ontimeupdate = null;
        resolveAfterSeek();
      };
      video.onseeked = () => {
        video.onseeked = null;
        resolveAfterSeek();
      };
      try {
        video.currentTime = 1e101;
      } catch {
        finalize(width, height, 0);
      }
    };

    video.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      cleanup();
      URL.revokeObjectURL(objectUrl);
      reject(new Error('File video tidak dapat dibaca browser. Gunakan file MP4 (H.264) atau WebM yang valid.'));
    };

    video.src = objectUrl;
  });
}

export function deriveStatusApiUrl(uploadApiUrl: string): string {
  const trimmed = uploadApiUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/\/upload$/i.test(trimmed)) {
    return trimmed.replace(/\/upload$/i, '/status');
  }
  return `${trimmed}/status`;
}

export interface BackendCheckResult {
  ok: boolean;
  statusUrl: string;
  message: string;
}

export async function checkShortsBackendHealth(
  uploadApiUrl: string,
  idToken?: string
): Promise<BackendCheckResult> {
  const statusUrl = deriveStatusApiUrl(uploadApiUrl);
  if (!statusUrl) {
    return {
      ok: false,
      statusUrl: '',
      message: 'URL Backend Relayer belum diisi.',
    };
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8000);

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }
    const res = await fetch(statusUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });

    if (!res.ok) {
      let detail = '';
      try {
        const errJson = (await res.json()) as { error?: string; message?: string };
        detail = errJson.message || errJson.error || '';
      } catch {
        // ignore non-JSON body
      }
      if (res.status === 404) {
        return {
          ok: false,
          statusUrl,
          message: `Endpoint status belum aktif (HTTP 404) di ${statusUrl}. Pastikan backend relayer Hostinger sudah berjalan.`,
        };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          statusUrl,
          message: `Autentikasi ditolak backend (HTTP ${res.status}). ${detail || 'Periksa verifikasi Firebase ID Token di server.'}`,
        };
      }
      return {
        ok: false,
        statusUrl,
        message: `Backend merespons HTTP ${res.status}. ${detail || 'Periksa log server relayer.'}`,
      };
    }

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      channelHandle?: string;
      message?: string;
    };

    if (data.ok === false) {
      return {
        ok: false,
        statusUrl,
        message: data.message || 'Backend relayer melaporkan status belum siap.',
      };
    }

    return {
      ok: true,
      statusUrl,
      message:
        data.message ||
        `Koneksi backend relayer aktif (${data.channelHandle || '@samuderakepriTV'}).`,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        ok: false,
        statusUrl,
        message: `Waktu koneksi ke ${statusUrl} habis (timeout 8 detik).`,
      };
    }
    return {
      ok: false,
      statusUrl,
      message: `Gagal terhubung ke backend relayer (${statusUrl}). Pastikan server aktif dan mengizinkan CORS dari domain studio ini.`,
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export interface ShortsUploadRequestPayload {
  uploadApiUrl: string;
  idToken: string;
  videoFile: File;
  newsId: string;
  title: string;
  description: string;
  tags: string;
  hashtags: string;
  privacyStatus: YouTubePrivacyStatus;
  containsSyntheticMedia: boolean;
  playlistName: string;
  playlistId: string;
  sourceUrl: string;
  width: number;
  height: number;
  durationSec: number;
}

export interface ShortsUploadResponse {
  ok: true;
  youtubeVideoId: string;
  youtubeUrl: string;
}

export async function uploadVideoToShortsBackend(
  payload: ShortsUploadRequestPayload
): Promise<ShortsUploadResponse> {
  const formData = new FormData();
  formData.append('video', payload.videoFile);
  formData.append('newsId', payload.newsId);
  formData.append('title', payload.title);
  formData.append('description', payload.description);
  formData.append('tags', payload.tags);
  formData.append('hashtags', payload.hashtags);
  formData.append('privacyStatus', payload.privacyStatus);
  formData.append('containsSyntheticMedia', String(payload.containsSyntheticMedia));
  formData.append('playlistName', payload.playlistName);
  formData.append('playlistId', payload.playlistId);
  formData.append('sourceUrl', payload.sourceUrl);
  formData.append('aspectRatio', '9:16');
  formData.append('width', String(Math.round(payload.width)));
  formData.append('height', String(Math.round(payload.height)));
  formData.append('durationSec', String(Math.round(payload.durationSec)));

  let res: Response;
  try {
    res = await fetch(payload.uploadApiUrl.trim(), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${payload.idToken}`,
      },
      body: formData,
    });
  } catch {
    throw new Error(
      'Gagal terhubung ke backend relayer YouTube. Periksa apakah endpoint Hostinger sudah aktif dan mengizinkan CORS.'
    );
  }

  let body: {
    ok?: boolean;
    youtubeVideoId?: string;
    youtubeUrl?: string;
    error?: string;
    message?: string;
  } = {};

  try {
    body = (await res.json()) as typeof body;
  } catch {
    // Non-JSON response
  }

  if (!res.ok || body.ok === false) {
    if (res.status === 404) {
      throw new Error('Endpoint upload YouTube Shorts belum aktif (HTTP 404).');
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        body.message || 'Token autentikasi Admin tidak valid atau ditolak oleh backend.'
      );
    }
    if (res.status === 429) {
      throw new Error(
        body.message || 'Kuota upload harian YouTube Data API telah habis. Coba lagi besok.'
      );
    }
    if (res.status === 400) {
      throw new Error(
        body.message || 'Permintaan ditolak backend (pastikan video vertikal 9:16 dan metadata valid).'
      );
    }
    throw new Error(
      body.message || body.error || `Gagal mengirim video ke backend (HTTP ${res.status}).`
    );
  }

  if (!body.youtubeVideoId || !body.youtubeUrl) {
    throw new Error(
      'Backend merespons sukses tetapi tidak menyertakan youtubeVideoId dan youtubeUrl.'
    );
  }

  return {
    ok: true,
    youtubeVideoId: body.youtubeVideoId,
    youtubeUrl: body.youtubeUrl,
  };
}
