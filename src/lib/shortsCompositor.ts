import { STUDIO_FALLBACK_BACKDROPS } from '../types/broadcast';

export interface ShortsRenderProgress {
  percent: number;
  stage: string;
  elapsedSec: number;
  totalSec: number;
}

export interface RenderShortsVideoOptions {
  newsId: string;
  title: string;
  category: string;
  publishedAt: string;
  narrationText: string;
  tickerText?: string;
  presenterName: string;
  presenterRole: string;
  presenterPortraitUrl: string;
  fallbackPortraitUrl?: string;
  backgroundImageUrl: string;
  localBackgroundImageUrl?: string;
  fallbackBackdropUrl?: string;
  backgroundVideoFile?: File | null;
  backgroundImageFile?: File | null;
  ttsAudioUrl?: string;
  customTtsAudioFile?: File | null;
  bgVideoAudioVolume?: number;
  maxDurationSec: number;
  channelHandle?: string;
  monitorAudio?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ShortsRenderProgress) => void;
}

export interface RenderShortsVideoResult {
  file: File;
  mimeType: string;
  width: 1080;
  height: 1920;
  durationSec: number;
  usedAudioSource: 'custom_tts' | 'edge_tts_mp3' | 'bg_video_only';
  usedVisualSource: 'custom_video' | 'custom_image' | 'news_photo' | 'studio_fallback';
}

const CANVAS_WIDTH = 1080;
const CANVAS_HEIGHT = 1920;
const TARGET_FPS = 30;

function pickSupportedRecorderMimeType(): {
  mimeType: string;
  baseType: 'video/mp4' | 'video/webm';
  ext: 'mp4' | 'webm';
} {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Browser ini tidak mendukung MediaRecorder untuk merender video Shorts.');
  }
  const candidates: Array<{
    mimeType: string;
    baseType: 'video/mp4' | 'video/webm';
    ext: 'mp4' | 'webm';
  }> = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', baseType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1,mp4a', baseType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/mp4', baseType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', baseType: 'video/webm', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', baseType: 'video/webm', ext: 'webm' },
    { mimeType: 'video/webm', baseType: 'video/webm', ext: 'webm' },
  ];

  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate.mimeType)) {
      return candidate;
    }
  }
  return { mimeType: 'video/webm', baseType: 'video/webm', ext: 'webm' };
}

function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Gagal memuat gambar: ${url}`));
    img.src = url;
  });
}

async function loadSafeCorsImage(url: string): Promise<{
  image: HTMLImageElement;
  objectUrlToRevoke: string | null;
}> {
  if (!url) {
    throw new Error('URL gambar kosong');
  }
  // Same-origin or blob/data URLs can be loaded directly
  const isSameOriginOrLocal =
    url.startsWith('/') || url.startsWith('blob:') || url.startsWith('data:');
  if (isSameOriginOrLocal) {
    const image = await loadImageFromUrl(url);
    return { image, objectUrlToRevoke: null };
  }

  // External URLs must pass CORS fetch cleanly so HTMLCanvasElement never gets tainted
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { mode: 'cors', signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) {
      throw new Error(`Bukan respons gambar valid (${blob.type || 'unknown'})`);
    }
    const objUrl = URL.createObjectURL(blob);
    try {
      const image = await loadImageFromUrl(objUrl);
      return { image, objectUrlToRevoke: objUrl };
    } catch (err) {
      URL.revokeObjectURL(objUrl);
      throw err;
    }
  } finally {
    window.clearTimeout(timer);
  }
}

function normalizeExternalImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return trimmed;
  }
  try {
    return new URL(trimmed).toString();
  } catch {
    return encodeURI(trimmed);
  }
}

async function loadNewsBackgroundWithCors(
  localUrl: string | undefined,
  externalUrl: string
): Promise<{
  image: HTMLImageElement;
  objectUrlToRevoke: string | null;
}> {
  const candidates: string[] = [];
  if (localUrl && localUrl.trim()) {
    candidates.push(localUrl.trim());
  }

  const normalized = normalizeExternalImageUrl(externalUrl);
  if (normalized) {
    candidates.push(normalized);
    if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
      const encoded = encodeURIComponent(normalized);
      // Cloudflare-backed wsrv.nl serves Access-Control-Allow-Origin: * for WordPress news images
      candidates.push(`https://wsrv.nl/?url=${encoded}&w=1080&we`);
      candidates.push(`https://wsrv.nl/?url=${encoded}&output=jpg`);
    }
  }

  let lastErr: unknown = new Error('Tidak ada URL foto berita yang tersedia.');
  for (const candidate of candidates) {
    try {
      return await loadSafeCorsImage(candidate);
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Gagal memuat foto berita.');
}

function loadBackgroundVideoElement(file: File): Promise<{
  video: HTMLVideoElement;
  objectUrl: string;
}> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'auto';
    video.playsInline = true;
    video.loop = true;
    video.muted = false;

    const cleanupFailure = (reason: string) => {
      video.onloadeddata = null;
      video.onerror = null;
      URL.revokeObjectURL(objectUrl);
      reject(new Error(reason));
    };

    const timer = window.setTimeout(() => {
      cleanupFailure('Waktu muat video latar habis.');
    }, 10000);

    video.onloadeddata = () => {
      window.clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      resolve({ video, objectUrl });
    };

    video.onerror = () => {
      window.clearTimeout(timer);
      cleanupFailure('Video latar tidak dapat diputar oleh browser.');
    };

    video.src = objectUrl;
  });
}

async function decodeTtsAudioBuffer(
  audioCtx: AudioContext,
  customFile: File | null | undefined,
  audioUrl: string | undefined
): Promise<{
  buffer: AudioBuffer | null;
  sourceKind: 'custom_tts' | 'edge_tts_mp3' | null;
}> {
  if (customFile) {
    const raw = await customFile.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(raw.slice(0));
    return { buffer: decoded, sourceKind: 'custom_tts' };
  }

  if (audioUrl && audioUrl.trim()) {
    const res = await fetch(audioUrl.trim(), { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Gagal mengunduh file audio narasi (${res.status}).`);
    }
    const raw = await res.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(raw.slice(0));
    return { buffer: decoded, sourceKind: 'edge_tts_mp3' };
  }

  return { buffer: null, sourceKind: null };
}

function drawRoundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawMediaCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement,
  srcWidth: number,
  srcHeight: number,
  destW: number,
  destH: number,
  scaleFactor = 1,
  panX = 0,
  panY = 0
) {
  if (!srcWidth || !srcHeight) return;
  const coverScale = Math.max(destW / srcWidth, destH / srcHeight) * scaleFactor;
  const drawW = srcWidth * coverScale;
  const drawH = srcHeight * coverScale;
  const x = (destW - drawW) / 2 + panX;
  const y = (destH - drawH) / 2 + panY;
  ctx.drawImage(source, x, y, drawW, drawH);
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = word;
      } else {
        lines.push(word);
        current = '';
      }
      if (lines.length === maxLines - 1 && i < words.length - 1) {
        // Fill remaining words onto last line with ellipsis if needed
        let remainder = current ? `${current} ${words.slice(i + 1).join(' ')}` : words.slice(i + 1).join(' ');
        while (remainder.length > 4 && ctx.measureText(`${remainder}…`).width > maxWidth) {
          const lastSpace = remainder.lastIndexOf(' ');
          if (lastSpace <= 0) {
            remainder = remainder.slice(0, -2);
          } else {
            remainder = remainder.slice(0, lastSpace);
          }
        }
        lines.push(`${remainder.trim()}…`);
        return lines;
      }
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function buildCaptionSegments(narration: string): string[] {
  const clean = narration.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const chunks: string[] = [];
  const chunkSize = 13;
  for (let i = 0; i < words.length; i += chunkSize) {
    chunks.push(words.slice(i, i + chunkSize).join(' '));
  }
  return chunks;
}

function formatDateBadge(iso: string): string {
  if (!iso) return 'TERKINI';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'TERKINI';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
    .format(d)
    .toUpperCase();
}

export async function renderShortsVideo(
  options: RenderShortsVideoOptions
): Promise<RenderShortsVideoResult> {
  if (options.signal?.aborted) {
    throw new DOMException('Render dibatalkan.', 'AbortError');
  }

  const reportProgress = (percent: number, stage: string, elapsedSec = 0, totalSec = 0) => {
    options.onProgress?.({
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      stage,
      elapsedSec,
      totalSec,
    });
  };

  reportProgress(4, 'Mempersiapkan kanvas 1080×1920 & audio mixer...');

  const { mimeType, baseType, ext } = pickSupportedRecorderMimeType();
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = CANVAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Gagal menginisialisasi konteks 2D HTML5 Canvas.');
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const urlsToRevoke: string[] = [];
  let bgVideoEl: HTMLVideoElement | null = null;
  let bgImage: HTMLImageElement | null = null;
  let presenterImg: HTMLImageElement | null = null;
  let usedVisualSource: RenderShortsVideoResult['usedVisualSource'] = 'studio_fallback';
  let ttsSourceNode: AudioBufferSourceNode | null = null;
  let combinedStream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;

  try {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await Promise.race([
        document.fonts.ready,
        new Promise((resolve) => window.setTimeout(resolve, 1500)),
      ]);
    }
    // 1. Load Presenter Portrait (same-origin)
    reportProgress(10, 'Memuat foto presenter AI & aset studio...');
    try {
      const pRes = await loadSafeCorsImage(options.presenterPortraitUrl);
      presenterImg = pRes.image;
      if (pRes.objectUrlToRevoke) urlsToRevoke.push(pRes.objectUrlToRevoke);
    } catch {
      if (options.fallbackPortraitUrl) {
        try {
          const fpRes = await loadSafeCorsImage(options.fallbackPortraitUrl);
          presenterImg = fpRes.image;
          if (fpRes.objectUrlToRevoke) urlsToRevoke.push(fpRes.objectUrlToRevoke);
        } catch {
          presenterImg = null;
        }
      }
    }

    // 2. Load Background Visual (Custom Video -> Custom Image -> News Photo CORS -> Same-Origin Studio Backdrop)
    reportProgress(18, 'Memuat visual latar berita...');
    if (options.backgroundVideoFile) {
      const loadedVid = await loadBackgroundVideoElement(options.backgroundVideoFile);
      bgVideoEl = loadedVid.video;
      urlsToRevoke.push(loadedVid.objectUrl);
      usedVisualSource = 'custom_video';
    } else if (options.backgroundImageFile) {
      const imgUrl = URL.createObjectURL(options.backgroundImageFile);
      urlsToRevoke.push(imgUrl);
      bgImage = await loadImageFromUrl(imgUrl);
      usedVisualSource = 'custom_image';
    } else {
      try {
        const newsImg = await loadNewsBackgroundWithCors(
          options.localBackgroundImageUrl,
          options.backgroundImageUrl
        );
        bgImage = newsImg.image;
        if (newsImg.objectUrlToRevoke) urlsToRevoke.push(newsImg.objectUrlToRevoke);
        usedVisualSource = 'news_photo';
      } catch {
        const fallbackUrl = options.fallbackBackdropUrl || STUDIO_FALLBACK_BACKDROPS[0];
        const fbImg = await loadSafeCorsImage(fallbackUrl);
        bgImage = fbImg.image;
        if (fbImg.objectUrlToRevoke) urlsToRevoke.push(fbImg.objectUrlToRevoke);
        usedVisualSource = 'studio_fallback';
      }
    }

    if (options.signal?.aborted) {
      throw new DOMException('Render dibatalkan.', 'AbortError');
    }

    // 3. Decode TTS Audio Narration
    reportProgress(28, 'Mendekode audio narasi AI (TTS)...');
    const ttsDecoded = await decodeTtsAudioBuffer(
      audioCtx,
      options.customTtsAudioFile,
      options.ttsAudioUrl
    );

    let usedAudioSource: RenderShortsVideoResult['usedAudioSource'];
    let targetDurationSec: number;

    if (ttsDecoded.buffer && ttsDecoded.sourceKind) {
      usedAudioSource = ttsDecoded.sourceKind;
      targetDurationSec = Math.min(options.maxDurationSec, ttsDecoded.buffer.duration);
    } else if (bgVideoEl && Number.isFinite(bgVideoEl.duration) && bgVideoEl.duration > 0) {
      usedAudioSource = 'bg_video_only';
      targetDurationSec = Math.min(options.maxDurationSec, bgVideoEl.duration);
    } else {
      throw new Error(
        'Audio narasi AI (MP3/WAV) belum tersedia untuk berita ini. Unggah file audio narasi atau pilih berita yang memiliki MP3 edge-tts siap.'
      );
    }

    targetDurationSec = Math.max(3, Math.min(options.maxDurationSec, targetDurationSec));

    if (options.signal?.aborted) {
      throw new DOMException('Render dibatalkan.', 'AbortError');
    }

    // 4. Build Web Audio Mixing Graph -> MediaStreamAudioDestinationNode
    reportProgress(36, 'Menghubungkan jalur audio TTS & mixer...', 0, targetDurationSec);

    const audioDestination = audioCtx.createMediaStreamDestination();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;
    analyser.smoothingTimeConstant = 0.76;
    analyser.connect(audioDestination);

    if (options.monitorAudio) {
      const monitorGain = audioCtx.createGain();
      monitorGain.gain.value = 0.75;
      analyser.connect(monitorGain);
      monitorGain.connect(audioCtx.destination);
    }

    if (ttsDecoded.buffer) {
      ttsSourceNode = audioCtx.createBufferSource();
      ttsSourceNode.buffer = ttsDecoded.buffer;
      const ttsGain = audioCtx.createGain();
      ttsGain.gain.value = 1.0; // 100% narration clarity
      ttsSourceNode.connect(ttsGain);
      ttsGain.connect(analyser);
    }

    if (bgVideoEl) {
      try {
        const bgSource = audioCtx.createMediaElementSource(bgVideoEl);
        const bgGain = audioCtx.createGain();
        const clampedBgVol = Math.max(0, Math.min(1, options.bgVideoAudioVolume ?? 0.2));
        bgGain.gain.value = ttsDecoded.buffer ? clampedBgVol : Math.max(0.85, clampedBgVol);
        bgSource.connect(bgGain);
        bgGain.connect(analyser);
      } catch {
        // Video element may have no audio tracks; continue safely
      }
    }

    // 5. Capture Canvas Video Stream + Audio Stream into single MediaStream
    const canvasStream = canvas.captureStream(TARGET_FPS);
    combinedStream = new MediaStream([
      ...canvasStream.getVideoTracks(),
      ...audioDestination.stream.getAudioTracks(),
    ]);

    const recordedChunks: Blob[] = [];
    recorder = new MediaRecorder(combinedStream, {
      mimeType,
      videoBitsPerSecond: 4_800_000,
      audioBitsPerSecond: 128_000,
    });

    const activeRecorder = recorder;
    activeRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        recordedChunks.push(ev.data);
      }
    };

    const recorderStoppedPromise = new Promise<Blob>((resolve, reject) => {
      activeRecorder.onstop = () => {
        const blob = new Blob(recordedChunks, { type: baseType });
        resolve(blob);
      };
      activeRecorder.onerror = () => {
        reject(new Error('MediaRecorder mengalami kegagalan saat merekam video.'));
      };
    });

    // Precompute text layout & captions
    const cleanTitle = options.title.replace(/\s+/g, ' ').trim();
    const captionChunks = buildCaptionSegments(options.narrationText || cleanTitle);
    const dateLabel = formatDateBadge(options.publishedAt);
    const channelBadge = (options.channelHandle || '@samuderakepriTV').trim();
    const tickerFullText = (
      options.tickerText ||
      `BREAKING NEWS SAMUDERA KEPRI • ${cleanTitle} • SUMBER RESMI: PT MEDIA SAMUDERA KEPRI (SAMUDERAKEPRI.CO.ID) • LIVE AI BERITA 24/7 • `
    ).toUpperCase();

    const freqData = new Uint8Array(analyser.frequencyBinCount);
    const startedPerfMs = performance.now();
    const targetDurationMs = targetDurationSec * 1000;

    const drawFrame = (elapsedMs: number) => {
      const progress = Math.max(0, Math.min(1, elapsedMs / targetDurationMs));

      // Clear background
      ctx.fillStyle = '#060910';
      ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

      // A. Visual Background Layer (Video or Ken Burns Photo)
      if (bgVideoEl && bgVideoEl.readyState >= 2) {
        drawMediaCover(
          ctx,
          bgVideoEl,
          bgVideoEl.videoWidth || 1080,
          bgVideoEl.videoHeight || 1920,
          CANVAS_WIDTH,
          CANVAS_HEIGHT,
          1.0
        );
      } else if (bgImage) {
        const zoom = 1.02 + progress * 0.08;
        const panX = Math.sin(progress * Math.PI) * -18;
        const panY = (progress - 0.5) * -24;
        drawMediaCover(
          ctx,
          bgImage,
          bgImage.naturalWidth || 1280,
          bgImage.naturalHeight || 720,
          CANVAS_WIDTH,
          CANVAS_HEIGHT,
          zoom,
          panX,
          panY
        );
      }

      // Measured broadcast contrast scrim
      const scrim = ctx.createLinearGradient(0, 0, 0, CANVAS_HEIGHT);
      scrim.addColorStop(0, 'rgba(6, 9, 16, 0.88)');
      scrim.addColorStop(0.28, 'rgba(11, 15, 23, 0.42)');
      scrim.addColorStop(0.55, 'rgba(11, 15, 23, 0.56)');
      scrim.addColorStop(0.84, 'rgba(6, 9, 16, 0.94)');
      scrim.addColorStop(1, 'rgba(6, 9, 16, 0.98)');
      ctx.fillStyle = scrim;
      ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

      // Subtle vertical frame accent
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.22)';
      ctx.lineWidth = 4;
      ctx.strokeRect(20, 20, CANVAS_WIDTH - 40, CANVAS_HEIGHT - 40);

      // B. Top Safe-Area Zone (~14% top = y 268)
      const headerY = 264;

      // BREAKING NEWS / LIVE AI BERITA pill
      drawRoundRectPath(ctx, 52, headerY, 540, 58, 10);
      ctx.fillStyle = 'rgba(11, 15, 23, 0.9)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
      ctx.stroke();

      // Blinking broadcast indicator dot
      const pulse = 0.65 + 0.35 * Math.sin((elapsedMs / 1000) * 6);
      ctx.beginPath();
      ctx.arc(84, headerY + 29, 10, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(225, 29, 72, ${pulse.toFixed(2)})`;
      ctx.fill();

      ctx.fillStyle = '#FBBF24';
      ctx.font = '700 22px "JetBrains Mono", "Outfit", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('BREAKING NEWS • LIVE AI BERITA', 108, headerY + 30);

      // Brand badge: SAMUDERAKEPRI.CO.ID (placed below or beside safely inside right margin)
      drawRoundRectPath(ctx, 52, headerY + 74, 386, 46, 8);
      ctx.fillStyle = 'rgba(17, 24, 39, 0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Geometric Samudera Kepri wave emblem
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(68, headerY + 87, 10, 20);
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(82, headerY + 83, 10, 24);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 21px "Outfit", "Plus Jakarta Sans", sans-serif';
      ctx.fillText('SAMUDERAKEPRI.CO.ID', 104, headerY + 98);

      // C. Presenter AI Card + Live Audio Visualizer (y = 412)
      const cardX = 52;
      const cardY = 412;
      const cardW = 860; // Leaves comfortable right safe margin for YouTube Shorts UI
      const cardH = 128;

      drawRoundRectPath(ctx, cardX, cardY, cardW, cardH, 16);
      ctx.fillStyle = 'rgba(11, 15, 23, 0.86)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Presenter Portrait
      if (presenterImg) {
        ctx.save();
        drawRoundRectPath(ctx, cardX + 16, cardY + 16, 96, 96, 12);
        ctx.clip();
        const pScale = Math.max(96 / (presenterImg.naturalWidth || 400), 96 / (presenterImg.naturalHeight || 400));
        const pw = (presenterImg.naturalWidth || 400) * pScale;
        const ph = (presenterImg.naturalHeight || 400) * pScale;
        ctx.drawImage(
          presenterImg,
          cardX + 16 + (96 - pw) / 2,
          cardY + 16 + (96 - ph) / 2,
          pw,
          ph
        );
        ctx.restore();

        drawRoundRectPath(ctx, cardX + 16, cardY + 16, 96, 96, 12);
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      // Presenter Name & Role
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 30px "Outfit", "Plus Jakarta Sans", sans-serif';
      ctx.fillText(options.presenterName, cardX + 132, cardY + 46);

      ctx.fillStyle = '#FBBF24';
      ctx.font = '600 20px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(options.presenterRole || 'Presenter Berita AI · Resmi', cardX + 132, cardY + 84);

      // Live Audio Spectrum Visualizer Bars inside Presenter Card
      analyser.getByteFrequencyData(freqData);
      const barCount = 14;
      const eqStartX = cardX + cardW - 220;
      const eqBottomY = cardY + cardH - 28;
      for (let b = 0; b < barCount; b += 1) {
        const sample = freqData[b % freqData.length] || 0;
        const norm = Math.max(0.14, Math.min(1, sample / 210));
        const barH = Math.round(12 + norm * 58);
        const bx = eqStartX + b * 14;
        const by = eqBottomY - barH;
        drawRoundRectPath(ctx, bx, by, 8, barH, 4);
        ctx.fillStyle = norm > 0.6 ? '#F59E0B' : '#38BDF8';
        ctx.fill();
      }

      // D. Editorial Story Card (Headline + Category + Live Subtitle)
      // Positioned cleanly in lower-middle safe area (leaving bottom 20% clear = 384px)
      const headlineBoxX = 52;
      const headlineBoxW = 876; // Leaves >150px clear on the right edge for YouTube Shorts buttons

      // Category + Date Pill
      const categoryLabel = (options.category || 'BERITA KEPRI').toUpperCase();
      ctx.font = '800 22px "Outfit", sans-serif';
      const catTextW = ctx.measureText(categoryLabel).width;
      const catBoxW = Math.min(320, catTextW + 34);
      const catY = 768;

      drawRoundRectPath(ctx, headlineBoxX, catY, catBoxW, 44, 6);
      ctx.fillStyle = '#F59E0B';
      ctx.fill();

      ctx.fillStyle = '#0B0F17';
      ctx.fillText(categoryLabel, headlineBoxX + 17, catY + 23);

      ctx.fillStyle = '#E2E8F0';
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillText(`• ${dateLabel}`, headlineBoxX + catBoxW + 18, catY + 23);

      // Headline Container
      ctx.font = '800 40px "Outfit", "Plus Jakarta Sans", sans-serif';
      const titleLines = wrapTextLines(ctx, cleanTitle, headlineBoxW - 60, 4);
      const titleLineHeight = 52;
      const headlineBoxY = 828;
      const headlineBoxH = Math.max(130, titleLines.length * titleLineHeight + 48);

      drawRoundRectPath(ctx, headlineBoxX, headlineBoxY, headlineBoxW, headlineBoxH, 16);
      ctx.fillStyle = 'rgba(11, 15, 23, 0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Gold accent bar on left edge of headline box
      drawRoundRectPath(ctx, headlineBoxX, headlineBoxY, 8, headlineBoxH, 4);
      ctx.fillStyle = '#F59E0B';
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 40px "Outfit", "Plus Jakarta Sans", sans-serif';
      titleLines.forEach((line, idx) => {
        ctx.fillText(line, headlineBoxX + 32, headlineBoxY + 46 + idx * titleLineHeight);
      });

      // Live Narration Subtitle Box
      const subBoxY = headlineBoxY + headlineBoxH + 22;
      const activeChunkIdx =
        captionChunks.length > 0
          ? Math.min(captionChunks.length - 1, Math.floor(progress * captionChunks.length))
          : 0;
      const activeCaption = captionChunks[activeChunkIdx] || cleanTitle;

      ctx.font = '500 27px "Plus Jakarta Sans", sans-serif';
      const captionLines = wrapTextLines(ctx, activeCaption, headlineBoxW - 52, 3);
      const subLineH = 38;
      const subBoxH = Math.max(106, captionLines.length * subLineH + 54);

      drawRoundRectPath(ctx, headlineBoxX, subBoxY, headlineBoxW, subBoxH, 14);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#F1F5F9';
      ctx.font = '500 27px "Plus Jakarta Sans", sans-serif';
      captionLines.forEach((line, idx) => {
        ctx.fillText(line, headlineBoxX + 26, subBoxY + 38 + idx * subLineH);
      });

      // Progress track inside caption box
      const progTrackY = subBoxY + subBoxH - 18;
      drawRoundRectPath(ctx, headlineBoxX + 24, progTrackY, headlineBoxW - 48, 7, 4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.fill();

      drawRoundRectPath(
        ctx,
        headlineBoxX + 24,
        progTrackY,
        Math.max(16, (headlineBoxW - 48) * progress),
        7,
        4
      );
      ctx.fillStyle = '#F59E0B';
      ctx.fill();

      // E. Lower-Third / Running Text Ticker (safely above 20% bottom YouTube Shorts UI zone: 1536..1920)
      const tickerY = 1368;
      const tickerX = 48;
      const tickerW = CANVAS_WIDTH - 96;
      const tickerH = 62;

      drawRoundRectPath(ctx, tickerX, tickerY, tickerW, tickerH, 10);
      ctx.fillStyle = 'rgba(11, 15, 23, 0.94)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Ticker Left Tag
      drawRoundRectPath(ctx, tickerX, tickerY, 156, tickerH, 10);
      ctx.fillStyle = '#F59E0B';
      ctx.fill();
      ctx.fillStyle = '#0B0F17';
      ctx.font = '800 22px "Outfit", sans-serif';
      ctx.fillText('TERKINI', tickerX + 28, tickerY + 32);

      // Scrolling Ticker Text clipped inside ticker region
      ctx.save();
      ctx.beginPath();
      ctx.rect(tickerX + 166, tickerY, tickerW - 180, tickerH);
      ctx.clip();

      ctx.font = '600 23px "Plus Jakarta Sans", sans-serif';
      ctx.fillStyle = '#F8FAFC';
      const tickerWidthPx = ctx.measureText(tickerFullText).width;
      const scrollOffset = ((elapsedMs / 1000) * 140) % (tickerWidthPx + 120);
      const textStartX = tickerX + 176 - scrollOffset;
      ctx.fillText(tickerFullText, textStartX, tickerY + 32);
      ctx.fillText(tickerFullText, textStartX + tickerWidthPx + 120, tickerY + 32);
      ctx.restore();

      // Source Credit Line right below ticker (still above y=1500 safe line)
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '600 20px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(
        `Sumber Resmi: PT Media Samudera Kepri • samuderakepri.co.id • ${channelBadge}`,
        52,
        1466
      );
    };

    // Draw initial frame before starting MediaRecorder
    drawFrame(0);
    reportProgress(42, 'Merekam video 1080×1920 & suara narasi AI...', 0, targetDurationSec);

    if (bgVideoEl) {
      bgVideoEl.currentTime = 0;
      await bgVideoEl.play().catch(() => {
        // Ignore autoplay warning if audioCtx already unlocked
      });
    }

    activeRecorder.start(500);
    if (ttsSourceNode) {
      ttsSourceNode.start(0);
    }

    await new Promise<void>((resolve, reject) => {
      let finished = false;
      const intervalId = window.setInterval(() => {
        if (options.signal?.aborted) {
          finished = true;
          window.clearInterval(intervalId);
          reject(new DOMException('Render dibatalkan oleh admin.', 'AbortError'));
          return;
        }
        const elapsedMs = performance.now() - startedPerfMs;
        drawFrame(elapsedMs);

        const elapsedSec = Math.min(targetDurationSec, elapsedMs / 1000);
        const pct = 42 + (elapsedSec / targetDurationSec) * 53;
        reportProgress(
          pct,
          `Merender frame 9:16 & audio narasi (${elapsedSec.toFixed(1)}s / ${targetDurationSec.toFixed(1)}s)`,
          elapsedSec,
          targetDurationSec
        );

        if (elapsedMs >= targetDurationMs + 150 && !finished) {
          finished = true;
          window.clearInterval(intervalId);
          resolve();
        }
      }, Math.round(1000 / TARGET_FPS));
    });

    reportProgress(96, 'Menyelesaikan pengkodean file video final...', targetDurationSec, targetDurationSec);

    if (ttsSourceNode) {
      try {
        ttsSourceNode.stop();
      } catch {
        // Already ended
      }
    }
    if (bgVideoEl) {
      bgVideoEl.pause();
    }

    if (activeRecorder.state !== 'inactive') {
      activeRecorder.stop();
    }

    const finalBlob = await recorderStoppedPromise;
    combinedStream.getTracks().forEach((t) => t.stop());

    const safeNewsId = options.newsId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const finalFile = new File([finalBlob], `samuderakepri_shorts_${safeNewsId}.${ext}`, {
      type: baseType,
    });

    reportProgress(100, 'Video Shorts siap dipratinjau & diunggah!', targetDurationSec, targetDurationSec);

    return {
      file: finalFile,
      mimeType: baseType,
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
      durationSec: Number(targetDurationSec.toFixed(2)),
      usedAudioSource,
      usedVisualSource,
    };
  } finally {
    if (ttsSourceNode) {
      try {
        ttsSourceNode.stop();
      } catch {
        // ignore
      }
    }
    if (bgVideoEl) {
      try {
        bgVideoEl.pause();
      } catch {
        // ignore
      }
    }
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    if (combinedStream) {
      combinedStream.getTracks().forEach((t) => t.stop());
    }
    urlsToRevoke.forEach((u) => URL.revokeObjectURL(u));
    try {
      await audioCtx.close();
    } catch {
      // Ignore close errors
    }
  }
}
