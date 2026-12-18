import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Eye,
  EyeOff,
  MonitorPlay,
  Play,
  Radio,
  Settings,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { subscribeBroadcastSettings } from '../lib/firebase';
import { fetchLiveWordPressQueue, loadStaticPlaylist } from '../lib/wordpress';
import {
  BroadcastSettings,
  DEFAULT_BROADCAST_SETTINGS,
  PlaylistItem,
  resolveActivePresenter,
  STUDIO_FALLBACK_BACKDROPS,
} from '../types/broadcast';

interface ShortsPageProps {
  onNavigatePlayer: () => void;
  onNavigateAdmin: () => void;
}

function formatShortDate(iso: string): string {
  if (!iso) return 'Terkini';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Terkini';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

const PREVIEW_IDLE_DURATION_MS = 22000;

export function ShortsPage({ onNavigatePlayer, onNavigateAdmin }: ShortsPageProps) {
  const [settings, setSettings] = useState<BroadcastSettings>(DEFAULT_BROADCAST_SETTINGS);
  const [playlist, setPlaylist] = useState<PlaylistItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isCleanRecordMode, setIsCleanRecordMode] = useState(false);
  const [showSafeAreaGuide, setShowSafeAreaGuide] = useState(false);
  const [segmentProgress, setSegmentProgress] = useState(0);
  const [imgFallbackIdx, setImgFallbackIdx] = useState<number | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const progressRef = useRef<number | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeBroadcastSettings(
      (next) => setSettings(next),
      () => {
        // Fallback silently to defaults
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadNews() {
      const staticData = await loadStaticPlaylist();
      if (!cancelled && staticData && staticData.items.length > 0) {
        setPlaylist(staticData.items);
        return;
      }
      const liveItems = await fetchLiveWordPressQueue();
      if (!cancelled && liveItems && liveItems.length > 0) {
        setPlaylist(liveItems);
      }
    }
    void loadNews();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeItem = playlist[currentIndex] ?? null;

  const activePresenter = useMemo(
    () =>
      resolveActivePresenter(
        activeItem,
        currentIndex,
        settings.presenterVoice,
        settings.presenterName
      ),
    [activeItem, currentIndex, settings.presenterName, settings.presenterVoice]
  );

  useEffect(() => {
    setImgFallbackIdx(null);
  }, [activeItem?.id]);

  const stopPlayback = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (progressRef.current !== null) {
      window.clearInterval(progressRef.current);
      progressRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const goNext = useCallback(() => {
    if (playlist.length === 0) return;
    setCurrentIndex((prev) => (prev + 1) % playlist.length);
  }, [playlist.length]);

  const goPrev = useCallback(() => {
    if (playlist.length === 0) return;
    setCurrentIndex((prev) => (prev - 1 + playlist.length) % playlist.length);
  }, [playlist.length]);

  useEffect(() => {
    stopPlayback();
    setSegmentProgress(0);

    if (!isPreviewing || !activeItem) {
      return;
    }

    const startTimerFallback = (durationMs: number) => {
      const startedAt = Date.now();
      progressRef.current = window.setInterval(() => {
        const pct = Math.min(100, ((Date.now() - startedAt) / durationMs) * 100);
        setSegmentProgress(pct);
      }, 200);
      timerRef.current = window.setTimeout(() => {
        goNext();
      }, durationMs);
    };

    if (isMuted) {
      startTimerFallback(PREVIEW_IDLE_DURATION_MS);
      return stopPlayback;
    }

    const audio = audioRef.current;
    if (activeItem.audioUrl && audio) {
      audio.src = activeItem.audioUrl;
      audio.muted = false;

      const onTime = () => {
        if (audio.duration && Number.isFinite(audio.duration)) {
          setSegmentProgress(Math.min(100, (audio.currentTime / audio.duration) * 100));
        }
      };
      const onEnded = () => {
        setSegmentProgress(100);
        timerRef.current = window.setTimeout(() => goNext(), 450);
      };
      const onError = () => {
        startTimerFallback(PREVIEW_IDLE_DURATION_MS);
      };

      audio.addEventListener('timeupdate', onTime);
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);

      audio.play().catch(() => {
        startTimerFallback(PREVIEW_IDLE_DURATION_MS);
      });

      return () => {
        audio.removeEventListener('timeupdate', onTime);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        stopPlayback();
      };
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        const utterance = new SpeechSynthesisUtterance(activeItem.script || activeItem.title);
        utterance.lang = 'id-ID';
        utterance.rate = 1.04;
        const estMs = Math.max(18000, Math.min(48000, (activeItem.script || '').split(/\s+/).length * 400));
        const startedAt = Date.now();
        progressRef.current = window.setInterval(() => {
          setSegmentProgress(Math.min(98, ((Date.now() - startedAt) / estMs) * 100));
        }, 250);
        utterance.onend = () => {
          setSegmentProgress(100);
          timerRef.current = window.setTimeout(() => goNext(), 500);
        };
        utterance.onerror = () => startTimerFallback(PREVIEW_IDLE_DURATION_MS);
        window.speechSynthesis.speak(utterance);
        return stopPlayback;
      } catch {
        startTimerFallback(PREVIEW_IDLE_DURATION_MS);
        return stopPlayback;
      }
    }

    startTimerFallback(PREVIEW_IDLE_DURATION_MS);
    return stopPlayback;
  }, [activeItem, goNext, isMuted, isPreviewing, stopPlayback]);

  useEffect(() => stopPlayback, [stopPlayback]);

  const resolvedImageUrl = useMemo(() => {
    if (imgFallbackIdx !== null) {
      return STUDIO_FALLBACK_BACKDROPS[imgFallbackIdx % STUDIO_FALLBACK_BACKDROPS.length];
    }
    const newsPhoto = activeItem?.localImageUrl || activeItem?.imageUrl;
    if (newsPhoto) {
      return newsPhoto;
    }
    return STUDIO_FALLBACK_BACKDROPS[currentIndex % STUDIO_FALLBACK_BACKDROPS.length];
  }, [activeItem?.imageUrl, activeItem?.localImageUrl, currentIndex, imgFallbackIdx]);

  const narrationExcerpt = useMemo(() => {
    if (!activeItem) return 'Menyiapkan berita terkini dari Kepulauan Riau...';
    const raw = (activeItem.script || '').trim();
    if (raw.length <= 240) return raw;
    return `${raw.slice(0, 237).trim()}...`;
  }, [activeItem]);

  return (
    <div className="min-h-screen w-full bg-[#060910] text-slate-50 flex flex-col lg:flex-row items-center justify-center gap-6 lg:gap-10 p-0 sm:p-4 lg:p-6 overflow-x-hidden">
      <audio ref={audioRef} preload="auto" className="hidden" />

      {/* Desktop Left Control Rail (Hidden in Clean Record Mode) */}
      {!isCleanRecordMode && (
        <aside className="hidden lg:flex flex-col w-80 shrink-0 border border-white/10 bg-[#0B0F17] rounded-lg p-5 space-y-5">
          <div className="space-y-1.5 border-b border-white/10 pb-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-rose-400">
                Kanvas Vertikal 9:16
              </span>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                1080 × 1920
              </span>
            </div>
            <h2 className="font-display text-lg font-bold text-white">
              Preview YouTube Shorts
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Tata letak aman untuk UI YouTube Shorts (14% atas, 20% bawah, sisi kanan longgar). Siaran TV 16:9 utama tetap berjalan terpisah.
            </p>
          </div>

          {/* Primary Preview / Recording Controls */}
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setIsPreviewing((prev) => !prev)}
              className={`w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                isPreviewing
                  ? 'bg-rose-600 text-white hover:bg-rose-500'
                  : 'bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400'
              }`}
            >
              {isPreviewing ? (
                <>
                  <Square className="w-4 h-4 fill-current shrink-0" />
                  <span>Stop Preview</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current shrink-0" />
                  <span>Start Preview</span>
                </>
              )}
            </button>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={goPrev}
                disabled={playlist.length <= 1}
                className="flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-medium rounded border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-40 cursor-pointer"
              >
                <SkipBack className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                className="flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-medium rounded border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                {isMuted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5 text-amber-400" />}
                <span>{isMuted ? 'Bisu' : 'Suara'}</span>
              </button>
              <button
                type="button"
                onClick={goNext}
                disabled={playlist.length <= 1}
                className="flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-medium rounded border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-40 cursor-pointer"
              >
                <span>Next</span>
                <SkipForward className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Safe Area & Clean Record Toggles */}
          <div className="space-y-2 border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={() => setShowSafeAreaGuide((v) => !v)}
              className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded border transition-colors cursor-pointer ${
                showSafeAreaGuide
                  ? 'border-amber-500/50 bg-amber-500/10 text-amber-300'
                  : 'border-white/10 bg-[#111827] text-slate-300 hover:border-white/25'
              }`}
            >
              <span>Panduan Safe-Area Shorts</span>
              {showSafeAreaGuide ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => {
                setShowSafeAreaGuide(false);
                setIsCleanRecordMode(true);
              }}
              className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded border border-white/10 bg-[#111827] text-slate-300 hover:border-white/25 cursor-pointer"
            >
              <span>Mode Rekam Bersih (Sembunyikan Panel)</span>
              <Radio className="w-3.5 h-3.5 text-rose-400" />
            </button>
          </div>

          {/* Segment Selector */}
          <div className="space-y-2 border-t border-white/10 pt-4">
            <p className="text-xs font-semibold text-slate-300">
              Pilih Segmen Berita ({playlist.length})
            </p>
            <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
              {playlist.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setCurrentIndex(idx)}
                  className={`w-full text-left px-2.5 py-2 rounded border text-xs transition-colors cursor-pointer ${
                    idx === currentIndex
                      ? 'border-rose-500/60 bg-rose-500/15 text-white'
                      : 'border-white/5 bg-[#111827] text-slate-300 hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 mb-0.5">
                    <span>#{String(idx + 1).padStart(2, '0')} · {item.category}</span>
                  </div>
                  <p className="line-clamp-2 font-medium leading-snug">{item.title}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Route Navigation */}
          <div className="flex items-center gap-2 border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={onNavigatePlayer}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 cursor-pointer whitespace-nowrap"
            >
              <MonitorPlay className="w-3.5 h-3.5" />
              <span>TV 16:9</span>
            </button>
            <button
              type="button"
              onClick={onNavigateAdmin}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 cursor-pointer whitespace-nowrap"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Admin Studio</span>
            </button>
          </div>
        </aside>
      )}

      {/* Clean Record Mode Floating Exit Pill */}
      {isCleanRecordMode && (
        <button
          type="button"
          onClick={() => setIsCleanRecordMode(false)}
          className="fixed top-3 left-3 z-50 inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-black/75 border border-white/20 text-xs font-medium text-white hover:bg-black cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Keluar Mode Rekam</span>
        </button>
      )}

      {/* 9:16 Vertical Shorts Stage (target visual 1080x1920) */}
      <div className="relative w-full h-[100dvh] sm:h-[calc(100dvh-2.5rem)] sm:max-h-[920px] sm:aspect-[9/16] sm:w-auto bg-[#0B0F17] sm:rounded-xl overflow-hidden sm:border sm:border-white/15 shadow-2xl shrink-0">
        {/* Background News Photo / Visual */}
        <img
          key={`shorts-bg-${activeItem?.id ?? 'default'}-${resolvedImageUrl}`}
          src={resolvedImageUrl}
          alt={activeItem?.title || 'SamuderaKepri Live AI Berita'}
          referrerPolicy="no-referrer"
          decoding="async"
          onError={() => setImgFallbackIdx(currentIndex)}
          className={`absolute inset-0 w-full h-full object-cover ${
            isPreviewing ? 'animate-ken-burns' : ''
          }`}
        />

        {/* Measured Contrast Scrim for Outdoor / Mobile Daylight Legibility */}
        <div className="absolute inset-0 bg-gradient-to-b from-[#0B0F17]/80 via-[#0B0F17]/30 to-[#0B0F17]/95" />

        {/* Optional Safe-Area Visual Overlay Guides (YouTube Shorts UI zones) */}
        {showSafeAreaGuide && (
          <div className="absolute inset-0 z-30 pointer-events-none">
            <div className="h-[14%] border-b-2 border-dashed border-rose-400/80 bg-rose-500/15 flex items-end justify-center pb-1">
              <span className="font-mono text-[10px] font-semibold text-rose-200 bg-black/60 px-2 py-0.5 rounded">
                SAFE AREA ATAS (14% UI YouTube)
              </span>
            </div>
            <div className="absolute top-[14%] bottom-[20%] right-0 w-16 border-l-2 border-dashed border-amber-400/70 bg-amber-500/10 flex items-center justify-center">
              <span className="font-mono text-[9px] font-semibold text-amber-200 -rotate-90 whitespace-nowrap">
                TOMBOL LIKE / SHARE
              </span>
            </div>
            <div className="absolute bottom-0 inset-x-0 h-[20%] border-t-2 border-dashed border-rose-400/80 bg-rose-500/15 flex items-start justify-center pt-1">
              <span className="font-mono text-[10px] font-semibold text-rose-200 bg-black/60 px-2 py-0.5 rounded">
                SAFE AREA BAWAH (20% Judul & Channel YouTube)
              </span>
            </div>
          </div>
        )}

        {/* Safe-Area Content Container: Top ~14%, Bottom ~20%, Right Margin Longgar */}
        <div className="relative z-20 h-full w-full flex flex-col justify-between pt-[14%] pb-[20%] pl-4 pr-16 sm:pl-5 sm:pr-20">
          {/* Top Safe-Zone Brand & Compliance Header */}
          <header className="space-y-2">
            <div className="inline-flex items-center gap-2 bg-[#0B0F17]/88 backdrop-blur-md border border-amber-500/50 px-2.5 py-1 rounded-sm">
              <span className="w-2 h-2 bg-rose-500 shrink-0" aria-hidden="true" />
              <span className="font-mono text-[10px] sm:text-[11px] font-bold tracking-wider text-amber-400 whitespace-nowrap">
                SAMUDERA KEPRI • LIVE AI BERITA
              </span>
            </div>
            <div className="flex items-center gap-2 text-[10px] font-mono text-slate-200/90">
              <span>PRESENTER AI · SIARAN OTOMATIS</span>
            </div>
          </header>

          {/* Center-Lower Editorial Story Stack */}
          <div className="space-y-3.5">
            {/* Active AI Presenter Portrait + Equalizer */}
            <div className="inline-flex items-center gap-2.5 bg-[#0B0F17]/85 backdrop-blur-md border border-white/15 px-2.5 py-2 rounded">
              <img
                src={activePresenter.portraitUrl}
                alt={activePresenter.displayName}
                referrerPolicy="no-referrer"
                decoding="async"
                onError={(e) => {
                  if (
                    activePresenter.fallbackPortraitUrl &&
                    e.currentTarget.src !== activePresenter.fallbackPortraitUrl
                  ) {
                    e.currentTarget.src = activePresenter.fallbackPortraitUrl;
                  }
                }}
                className="w-10 h-10 rounded object-cover border border-amber-500/40 shrink-0"
              />
              <div className="min-w-0">
                <p className="font-display text-xs font-bold text-white truncate">
                  {activePresenter.displayName}
                </p>
                <p className="text-[10px] text-amber-400 truncate">
                  {activePresenter.role}
                </p>
              </div>
              <div className="flex items-end gap-0.5 h-4 pl-1.5" aria-hidden="true">
                <span className={`w-0.5 h-full bg-[#F59E0B] ${isPreviewing && !isMuted ? 'animate-eq-1' : 'opacity-40 scale-y-25'}`} />
                <span className={`w-0.5 h-full bg-[#F59E0B] ${isPreviewing && !isMuted ? 'animate-eq-2' : 'opacity-40 scale-y-50'}`} />
                <span className={`w-0.5 h-full bg-[#F59E0B] ${isPreviewing && !isMuted ? 'animate-eq-3' : 'opacity-40 scale-y-75'}`} />
                <span className={`w-0.5 h-full bg-[#F59E0B] ${isPreviewing && !isMuted ? 'animate-eq-4' : 'opacity-40 scale-y-40'}`} />
              </div>
            </div>

            {/* Category & Date Metadata (Unboxed typographic kicker) */}
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-200">
              <span className="bg-[#F59E0B] text-[#0B0F17] font-bold px-2 py-0.5 uppercase tracking-wider text-[10px]">
                {activeItem?.category || 'Kepulauan Riau'}
              </span>
              <span className="font-mono text-[11px] tabular-nums">
                {String(currentIndex + 1).padStart(2, '0')}/{String(Math.max(1, playlist.length)).padStart(2, '0')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-[11px] text-slate-300">
                {formatShortDate(activeItem?.publishedAt || '')}
              </span>
            </div>

            {/* Main Headline */}
            <h1 className="font-display text-lg sm:text-xl font-bold text-white leading-snug text-balance line-clamp-3 drop-shadow">
              {activeItem?.title || 'SamuderaKepri TV — Berita Terkini Kepulauan Riau'}
            </h1>

            {/* Concise Narration / Subtitle Area */}
            <div className="bg-[#0B0F17]/82 backdrop-blur-md border border-white/10 rounded p-3 space-y-2">
              <p className="text-xs sm:text-[13px] text-slate-100 leading-relaxed line-clamp-4">
                {narrationExcerpt}
              </p>
              <div className="h-1 w-full bg-white/10 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#F59E0B] transition-[width] duration-200 ease-linear"
                  style={{ width: `${segmentProgress}%` }}
                />
              </div>
            </div>

            {/* Official News Source Credit */}
            <p className="text-[10px] font-medium text-slate-300/95 tracking-wide">
              Sumber Resmi: samuderakepri.co.id · PT Media Samudera Kepri
            </p>
          </div>
        </div>

        {/* Mobile Bottom Bar Controls (Only on < lg screens when NOT in clean record mode) */}
        {!isCleanRecordMode && (
          <div className="lg:hidden absolute bottom-3 inset-x-3 z-40 flex items-center justify-between gap-2 bg-[#0B0F17]/92 backdrop-blur-md border border-white/15 rounded-lg p-2">
            <button
              type="button"
              onClick={() => setIsPreviewing((p) => !p)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded text-xs font-semibold cursor-pointer whitespace-nowrap ${
                isPreviewing ? 'bg-rose-600 text-white' : 'bg-[#F59E0B] text-[#0B0F17]'
              }`}
            >
              {isPreviewing ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              <span>{isPreviewing ? 'Stop Preview' : 'Start Preview'}</span>
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={goPrev}
                aria-label="Berita Sebelumnya"
                className="p-2 rounded bg-white/10 text-white cursor-pointer"
              >
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                aria-label="Suara"
                className="p-2 rounded bg-white/10 text-white cursor-pointer"
              >
                {isMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4 text-amber-400" />}
              </button>
              <button
                type="button"
                onClick={goNext}
                aria-label="Berita Berikutnya"
                className="p-2 rounded bg-white/10 text-white cursor-pointer"
              >
                <SkipForward className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onNavigateAdmin}
                aria-label="Admin"
                className="p-2 rounded bg-white/10 text-white cursor-pointer"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
