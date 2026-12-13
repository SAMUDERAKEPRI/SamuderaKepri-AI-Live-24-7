import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  Settings,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { HlsVideoPlayer } from '../components/HlsVideoPlayer';
import { subscribeBroadcastSettings } from '../lib/firebase';
import { fetchLiveWordPressQueue, loadStaticPlaylist } from '../lib/wordpress';
import {
  BroadcastSettings,
  DEFAULT_BROADCAST_SETTINGS,
  PlaylistItem,
  PRESENTER_PROFILES,
  STUDIO_FALLBACK_BACKDROPS,
} from '../types/broadcast';

interface PlayerPageProps {
  onNavigateAdmin: () => void;
}

function formatWibClock(date: Date): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(date)
    .replace(/\./g, ':');
}

function formatShortDate(iso: string): string {
  if (!iso) return 'Hari Ini';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Terkini';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

const MUTED_SEGMENT_DURATION_MS = 22000;
const FALLBACK_SPEECH_DURATION_MS = 32000;

export function PlayerPage({ onNavigateAdmin }: PlayerPageProps) {
  const [settings, setSettings] = useState<BroadcastSettings>(DEFAULT_BROADCAST_SETTINGS);
  const [playlist, setPlaylist] = useState<PlaylistItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [segmentProgress, setSegmentProgress] = useState(0);
  const [nowWib, setNowWib] = useState(() => formatWibClock(new Date()));
  const [imgFallbackIdx, setImgFallbackIdx] = useState<number | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const progressRef = useRef<number | null>(null);
  const isEmbedded = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  // Real-time WIB Clock
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowWib(formatWibClock(new Date()));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Subscribe to optional Firestore settings/ailive
  useEffect(() => {
    const unsubscribe = subscribeBroadcastSettings(
      (next) => {
        setSettings(next);
      },
      (err) => {
        console.warn('Menggunakan pengaturan studio default:', err.message);
      }
    );
    return unsubscribe;
  }, []);

  // Load /broadcast/playlist.json periodically (every 5 minutes) + live WP fallback if seed has no MP3
  const refreshPlaylist = useCallback(async () => {
    const staticData = await loadStaticPlaylist();
    if (staticData && staticData.items.length > 0) {
      const hasGeneratedAudio = staticData.items.some((item) => Boolean(item.audioUrl));
      if (hasGeneratedAudio) {
        setPlaylist(staticData.items);
        return;
      }
      // Preview / pre-action mode: try live WordPress REST API silently, fallback to staticData
      const liveItems = await fetchLiveWordPressQueue();
      if (liveItems && liveItems.length > 0) {
        setPlaylist(liveItems);
        return;
      }
      setPlaylist(staticData.items);
      return;
    }

    const liveItems = await fetchLiveWordPressQueue();
    if (liveItems && liveItems.length > 0) {
      setPlaylist(liveItems);
    }
  }, []);

  useEffect(() => {
    void refreshPlaylist();
    const interval = window.setInterval(() => {
      void refreshPlaylist();
    }, 5 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [refreshPlaylist]);

  const activeItem = playlist[currentIndex] ?? null;

  useEffect(() => {
    setImgFallbackIdx(null);
  }, [activeItem?.id]);

  const stopAllSpeechAndTimers = useCallback(() => {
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
    setIsSpeaking(false);
  }, []);

  const goNext = useCallback(() => {
    setPlaylist((curr) => {
      if (curr.length === 0) return curr;
      setCurrentIndex((prev) => (prev + 1) % curr.length);
      return curr;
    });
  }, []);

  const goPrev = useCallback(() => {
    setPlaylist((curr) => {
      if (curr.length === 0) return curr;
      setCurrentIndex((prev) => (prev - 1 + curr.length) % curr.length);
      return curr;
    });
  }, []);

  const startTimedProgression = useCallback(
    (durationMs: number) => {
      const startedAt = Date.now();
      setSegmentProgress(0);
      progressRef.current = window.setInterval(() => {
        const elapsed = Date.now() - startedAt;
        const pct = Math.min(100, (elapsed / durationMs) * 100);
        setSegmentProgress(pct);
      }, 200);
      timerRef.current = window.setTimeout(() => {
        goNext();
      }, durationMs);
    },
    [goNext]
  );

  const speakWithWebSpeech = useCallback(
    (text: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setIsSpeaking(true);
        startTimedProgression(FALLBACK_SPEECH_DURATION_MS);
        return;
      }

      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'id-ID';
        utterance.rate = 0.98;
        utterance.pitch = settings.presenterVoice === 'id-ID-ArdiNeural' ? 0.92 : 1.04;

        const voices = window.speechSynthesis.getVoices();
        const idVoices = voices.filter((v) =>
          v.lang.toLowerCase().startsWith('id')
        );
        if (idVoices.length > 0) {
          const preferMale = settings.presenterVoice === 'id-ID-ArdiNeural';
          const matched =
            idVoices.find((v) =>
              preferMale
                ? /ardi|male|pria|andika/i.test(v.name)
                : /gadis|female|wanita|damayanti/i.test(v.name)
            ) || idVoices[0];
          utterance.voice = matched;
        }

        const estimatedMs = Math.max(18000, Math.min(48000, text.split(/\s+/).length * 420));
        const startedAt = Date.now();
        setSegmentProgress(0);
        progressRef.current = window.setInterval(() => {
          const pct = Math.min(98, ((Date.now() - startedAt) / estimatedMs) * 100);
          setSegmentProgress(pct);
        }, 250);

        utterance.onstart = () => setIsSpeaking(true);
        utterance.onend = () => {
          setIsSpeaking(false);
          setSegmentProgress(100);
          timerRef.current = window.setTimeout(() => goNext(), 1000);
        };
        utterance.onerror = () => {
          setIsSpeaking(false);
          startTimedProgression(FALLBACK_SPEECH_DURATION_MS);
        };

        setIsSpeaking(true);
        window.speechSynthesis.speak(utterance);

        // Safety timeout in case speechSynthesis hangs silently
        timerRef.current = window.setTimeout(() => {
          window.speechSynthesis.cancel();
          goNext();
        }, estimatedMs + 8000);
      } catch {
        startTimedProgression(FALLBACK_SPEECH_DURATION_MS);
      }
    },
    [goNext, settings.presenterVoice, startTimedProgression]
  );

  // Playback orchestration in AI Studio mode
  useEffect(() => {
    stopAllSpeechAndTimers();
    setSegmentProgress(0);

    if (settings.mode === 'hls' && settings.hlsUrl) {
      return;
    }
    if (!activeItem) {
      return;
    }

    if (isMuted) {
      startTimedProgression(MUTED_SEGMENT_DURATION_MS);
      return () => {
        stopAllSpeechAndTimers();
      };
    }

    if (activeItem.audioUrl) {
      const audio = audioRef.current;
      if (audio) {
        audio.src = activeItem.audioUrl;
        audio.muted = false;

        const handleTimeUpdate = () => {
          if (audio.duration && Number.isFinite(audio.duration)) {
            setSegmentProgress(Math.min(100, (audio.currentTime / audio.duration) * 100));
          }
        };
        const handleEnded = () => {
          setIsSpeaking(false);
          setSegmentProgress(100);
          timerRef.current = window.setTimeout(() => goNext(), 900);
        };
        const handleError = () => {
          speakWithWebSpeech(activeItem.script);
        };

        audio.addEventListener('timeupdate', handleTimeUpdate);
        audio.addEventListener('ended', handleEnded);
        audio.addEventListener('error', handleError);

        audio
          .play()
          .then(() => {
            setIsSpeaking(true);
          })
          .catch(() => {
            // If autoplay blocked or audio file missing, try Web Speech or prompt unmute
            speakWithWebSpeech(activeItem.script);
          });

        return () => {
          audio.removeEventListener('timeupdate', handleTimeUpdate);
          audio.removeEventListener('ended', handleEnded);
          audio.removeEventListener('error', handleError);
          stopAllSpeechAndTimers();
        };
      }
    }

    speakWithWebSpeech(activeItem.script);

    return () => {
      stopAllSpeechAndTimers();
    };
  }, [
    activeItem,
    goNext,
    isMuted,
    settings.hlsUrl,
    settings.mode,
    speakWithWebSpeech,
    startTimedProgression,
    stopAllSpeechAndTimers,
  ]);

  const handleToggleMute = () => {
    setIsMuted((prev) => !prev);
  };

  const presenter =
    PRESENTER_PROFILES[settings.presenterVoice] || PRESENTER_PROFILES['id-ID-GadisNeural'];

  const isHlsActive = settings.mode === 'hls' && Boolean(settings.hlsUrl.trim());

  const resolvedImageUrl = useMemo(() => {
    if (imgFallbackIdx !== null) {
      return STUDIO_FALLBACK_BACKDROPS[imgFallbackIdx % STUDIO_FALLBACK_BACKDROPS.length];
    }
    if (activeItem?.imageUrl) {
      return activeItem.imageUrl;
    }
    return STUDIO_FALLBACK_BACKDROPS[currentIndex % STUDIO_FALLBACK_BACKDROPS.length];
  }, [activeItem?.imageUrl, currentIndex, imgFallbackIdx]);

  const tickerSegments = useMemo(() => {
    const items: string[] = [];
    if (settings.tickerText.trim()) {
      items.push(`INFO REDAKSI: ${settings.tickerText.trim()}`);
    }
    playlist.forEach((item) => {
      items.push(`[${item.category}] ${item.title}`);
    });
    if (items.length === 0) {
      items.push(
        'SamuderaKepri TV — Berita Terkini Kepulauan Riau · Batam · Tanjungpinang · Bintan · Karimun · Lingga · Natuna · Anambas'
      );
    }
    return items.join('   ·   ');
  }, [playlist, settings.tickerText]);

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#0B0F17] text-slate-50 select-none">
      {/* Hidden HTML5 audio element for edge-tts MP3 playback */}
      <audio ref={audioRef} preload="auto" className="hidden" />

      {/* Main Broadcast Canvas */}
      {isHlsActive ? (
        <HlsVideoPlayer src={settings.hlsUrl.trim()} isMuted={isMuted} />
      ) : (
        <div className="relative w-full h-full overflow-hidden">
          <img
            key={`${activeItem?.id ?? 'studio'}-${resolvedImageUrl}`}
            src={resolvedImageUrl}
            alt={activeItem?.title || 'SamuderaKepri TV Studio'}
            referrerPolicy="no-referrer"
            onError={() => setImgFallbackIdx(currentIndex)}
            className="w-full h-full object-cover animate-ken-burns"
          />
          {/* Editorial contrast scrims */}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-[#0B0F17]/45 to-[#0B0F17]/50" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0B0F17]/80 via-transparent to-[#0B0F17]/50" />
        </div>
      )}

      {/* Top Overlay Bar: Compliance Badge (Top-Left) + Compact Live & WIB Clock (Top-Right) */}
      <div className="absolute top-0 inset-x-0 z-20 flex items-start justify-between gap-3 px-4 pt-4 sm:px-6 sm:pt-5 pointer-events-none">
        {/* Mandatory Permanent Dewan Pers Compliance Badge */}
        <div className="pointer-events-auto flex flex-col gap-1">
          <div className="inline-flex items-center gap-2 bg-[#0B0F17]/88 backdrop-blur-md border border-amber-500/45 px-2.5 py-1 rounded-sm">
            <span className="w-1.5 h-1.5 bg-[#F59E0B] shrink-0" aria-hidden="true" />
            <span className="font-mono text-[10px] sm:text-xs font-semibold tracking-wider text-amber-400 whitespace-nowrap">
              PRESENTER AI · SIARAN OTOMATIS
            </span>
          </div>
          <span className="hidden sm:inline text-[10px] font-medium text-slate-300/90 tracking-wide pl-0.5">
            Peraturan Dewan Pers No. 1 Tahun 2025 · PT Media Samudera Kepri
          </span>
        </div>

        {/* Compact Live & WIB Clock (offset from corner to avoid WordPress theme watermark) */}
        <div className="pointer-events-auto mt-4 mr-3 sm:mt-3 sm:mr-8 flex items-center gap-2.5 bg-[#0B0F17]/85 backdrop-blur-md border border-white/15 px-3 py-1.5 rounded-sm">
          <span
            className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0"
            aria-hidden="true"
          />
          <span className="font-mono text-[11px] sm:text-xs font-semibold tracking-wider text-white whitespace-nowrap">
            {isHlsActive ? 'LIVE · HLS STREAM' : 'LIVE · AI STUDIO'}
          </span>
          <span className="text-white/25" aria-hidden="true">
            |
          </span>
          <span className="font-mono text-[11px] sm:text-xs text-amber-400 tabular-nums whitespace-nowrap">
            {nowWib} WIB
          </span>
        </div>
      </div>

      {/* Presenter Studio PiP Overlay positioned cleanly above the compact Lower-Third */}
      {!isHlsActive && (
        <aside
          aria-label="Presenter Studio AI"
          className="hidden sm:flex absolute right-4 sm:right-6 bottom-40 md:bottom-44 z-20 flex-col w-36 md:w-44 bg-[#0B0F17]/92 backdrop-blur-md border border-amber-500/40 rounded-sm overflow-hidden shadow-2xl"
        >
          <div className="relative aspect-square w-full overflow-hidden bg-slate-900">
            <img
              src={presenter.portraitUrl}
              alt={`${settings.presenterName} — ${presenter.role}`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-transparent to-transparent" />

            {/* Equalizer & Speaking State */}
            <div className="absolute bottom-2 left-2.5 right-2.5 flex items-end justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display text-xs font-bold text-white truncate">
                  {settings.presenterName || presenter.name}
                </p>
                <p className="text-[10px] text-amber-400 font-medium truncate">
                  {isSpeaking && !isMuted ? 'Sedang Membacakan' : 'Presenter AI'}
                </p>
              </div>
              <div
                className="flex items-end gap-0.5 h-4 shrink-0 pb-0.5"
                aria-hidden="true"
              >
                <span
                  className={`w-1 bg-[#F59E0B] rounded-t-xs ${
                    isSpeaking && !isMuted ? 'h-full animate-eq-1' : 'h-1.5 opacity-40'
                  }`}
                />
                <span
                  className={`w-1 bg-[#F59E0B] rounded-t-xs ${
                    isSpeaking && !isMuted ? 'h-full animate-eq-2' : 'h-2 opacity-40'
                  }`}
                />
                <span
                  className={`w-1 bg-[#F59E0B] rounded-t-xs ${
                    isSpeaking && !isMuted ? 'h-full animate-eq-3' : 'h-1 opacity-40'
                  }`}
                />
                <span
                  className={`w-1 bg-[#F59E0B] rounded-t-xs ${
                    isSpeaking && !isMuted ? 'h-full animate-eq-4' : 'h-2.5 opacity-40'
                  }`}
                />
                <span
                  className={`w-1 bg-[#F59E0B] rounded-t-xs ${
                    isSpeaking && !isMuted ? 'h-full animate-eq-5' : 'h-1.5 opacity-40'
                  }`}
                />
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Compact Lower-Third (max ~20% viewport height, gradient scrim, no narration paragraph) */}
      <section
        aria-label="Informasi Berita Terkini"
        className="absolute bottom-9 inset-x-0 z-20 bg-gradient-to-t from-black/95 via-black/75 to-transparent pt-6 pb-2.5 px-4 sm:px-6"
      >
        <div className="space-y-1.5 max-w-full">
          {/* Baris 1: Kategori, Indikator, Tanggal + Kontrol Mini sejajar kanan */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs min-w-0">
              {!isHlsActive && activeItem ? (
                <>
                  <span className="bg-[#F59E0B] text-[#0B0F17] font-bold px-2 py-0.5 uppercase tracking-wider text-[11px] whitespace-nowrap">
                    {activeItem.category}
                  </span>
                  <span className="font-mono text-slate-200 tabular-nums whitespace-nowrap">
                    Berita {String(currentIndex + 1).padStart(2, '0')}/
                    {String(playlist.length).padStart(2, '0')}
                  </span>
                  <span className="text-slate-500" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-300 whitespace-nowrap">
                    {formatShortDate(activeItem.publishedAt)}
                  </span>
                </>
              ) : (
                <>
                  <span className="bg-[#F59E0B] text-[#0B0F17] font-bold px-2 py-0.5 uppercase tracking-wider text-[11px] whitespace-nowrap">
                    {isHlsActive ? 'Siaran Langsung' : 'Studio Berita'}
                  </span>
                  <span className="text-slate-300 truncate">{settings.studioTagline}</span>
                </>
              )}
            </div>

            {/* Kontrol Mini Sejajar Kanan */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={isMuted ? 'Aktifkan Suara' : 'Bisukan Suara'}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-sm transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isMuted
                    ? 'bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 animate-pulse'
                    : 'bg-white/15 text-white border border-white/15 hover:bg-white/25'
                }`}
              >
                {isMuted ? (
                  <>
                    <VolumeX className="w-3.5 h-3.5 shrink-0" />
                    <span>Aktifkan Suara</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-3.5 h-3.5 shrink-0 text-[#F59E0B]" />
                    <span>Suara Aktif</span>
                  </>
                )}
              </button>

              {!isHlsActive && playlist.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={goPrev}
                    aria-label="Berita Sebelumnya"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-sm bg-white/10 text-slate-100 border border-white/10 hover:bg-white/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <SkipBack className="w-3 h-3 shrink-0" />
                    <span className="hidden sm:inline">Prev</span>
                  </button>
                  <button
                    type="button"
                    onClick={goNext}
                    aria-label="Berita Berikutnya"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-sm bg-white/10 text-slate-100 border border-white/10 hover:bg-white/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span className="hidden sm:inline">Next</span>
                    <SkipForward className="w-3 h-3 shrink-0" />
                  </button>
                </>
              )}

              {activeItem?.link && !isHlsActive && (
                <a
                  href={activeItem.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Baca artikel di samuderakepri.co.id"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-sm bg-white/10 text-slate-200 border border-white/10 hover:text-white hover:bg-white/20 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Baca</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              )}

              {!isEmbedded && (
                <button
                  type="button"
                  onClick={onNavigateAdmin}
                  aria-label="Buka Panel Admin"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-sm bg-white/10 text-slate-200 border border-white/10 hover:text-white hover:bg-white/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Settings className="w-3 h-3 shrink-0" />
                  <span className="hidden sm:inline">Admin</span>
                </button>
              )}
            </div>
          </div>

          {/* Baris 2: Judul Berita (maksimal 2 baris) */}
          <h1 className="font-display text-base sm:text-xl lg:text-2xl font-bold text-white leading-snug text-balance line-clamp-2 sm:pr-44 md:pr-52 max-w-5xl">
            {!isHlsActive && activeItem
              ? activeItem.title
              : 'SamuderaKepri TV — Informasi Terpercaya dari Kepulauan Riau'}
          </h1>
        </div>

        {/* Segment Progress Line */}
        {!isHlsActive && (
          <div className="absolute bottom-0 inset-x-0 h-0.5 bg-white/10">
            <div
              className="h-full bg-[#F59E0B] transition-[width] duration-200 ease-linear"
              style={{ width: `${segmentProgress}%` }}
            />
          </div>
        )}
      </section>

      {/* Pinned Running Text / Breaking News Ticker */}
      <footer
        aria-label="Berita Berjalan"
        className="absolute bottom-0 inset-x-0 z-30 h-9 bg-[#0B0F17] border-t border-amber-500/40 flex items-center overflow-hidden"
      >
        <div className="h-full px-3.5 bg-[#F59E0B] text-[#0B0F17] flex items-center shrink-0 font-display text-xs font-extrabold tracking-wide uppercase whitespace-nowrap">
          {settings.tickerText.trim() ? 'BREAKING NEWS' : 'SAMUDERAKEPRI.CO.ID'}
        </div>
        <div className="flex-1 overflow-hidden relative h-full flex items-center">
          <div className="animate-ticker text-xs sm:text-sm font-medium text-slate-100 whitespace-nowrap">
            <span className="px-6">{tickerSegments}</span>
            <span className="px-6" aria-hidden="true">
              {tickerSegments}
            </span>
          </div>
        </div>
      </footer>
    </main>
  );
}
