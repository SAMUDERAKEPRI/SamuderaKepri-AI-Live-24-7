import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  Radio,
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
  resolveActivePresenter,
  resolvePresenterAudioUrl,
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
const BUMPER_DURATION_MS = 1500;
const RESTING_EQ_LEVELS: [number, number, number, number, number] = [
  0.16, 0.2, 0.14, 0.22, 0.16,
];

export function PlayerPage({ onNavigateAdmin }: PlayerPageProps) {
  const [settings, setSettings] = useState<BroadcastSettings>(DEFAULT_BROADCAST_SETTINGS);
  const [playlist, setPlaylist] = useState<PlaylistItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [bumperCategory, setBumperCategory] = useState<string>('');
  const [segmentProgress, setSegmentProgress] = useState(0);
  const [nowWib, setNowWib] = useState(() => formatWibClock(new Date()));
  const [imgFallbackIdx, setImgFallbackIdx] = useState<number | null>(null);
  const [eqLevels, setEqLevels] =
    useState<[number, number, number, number, number]>(RESTING_EQ_LEVELS);
  const [speechEnergy, setSpeechEnergy] = useState(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const progressRef = useRef<number | null>(null);
  const bumperTimerRef = useRef<number | null>(null);
  const analyserRafRef = useRef<number | null>(null);

  // Web Audio API refs (single MediaElementSource per <audio> node)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);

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

  const stopAnalyserLoop = useCallback(() => {
    if (analyserRafRef.current !== null) {
      window.cancelAnimationFrame(analyserRafRef.current);
      analyserRafRef.current = null;
    }
    setEqLevels(RESTING_EQ_LEVELS);
    setSpeechEnergy(0);
  }, []);

  const ensureAudioAnalyser = useCallback((): AnalyserNode | null => {
    const audio = audioRef.current;
    if (!audio || typeof window === 'undefined') return null;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      if (!analyserRef.current) {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        analyserRef.current = analyser;
      }

      if (!sourceNodeRef.current) {
        const source = ctx.createMediaElementSource(audio);
        source.connect(analyserRef.current);
        analyserRef.current.connect(ctx.destination);
        sourceNodeRef.current = source;
      }

      return analyserRef.current;
    } catch {
      return null;
    }
  }, []);

  const startMp3AnalyserLoop = useCallback(() => {
    stopAnalyserLoop();
    const analyser = analyserRef.current;
    if (!analyser) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const tick = () => {
      analyser.getByteFrequencyData(dataArray);
      // Sample 5 vocal spectrum bins (indices 1..11 cover core voice frequencies)
      const b1 = (dataArray[1] + dataArray[2]) / 510;
      const b2 = (dataArray[3] + dataArray[4]) / 510;
      const b3 = (dataArray[5] + dataArray[6]) / 510;
      const b4 = (dataArray[7] + dataArray[8]) / 510;
      const b5 = (dataArray[9] + dataArray[10]) / 510;
      const avg = (b1 + b2 + b3 + b4 + b5) / 5;

      // Boost subtle speech dynamics while keeping silence flat
      const shape = (v: number) => Math.min(1, Math.max(0.14, v * 1.45));
      setEqLevels([shape(b1), shape(b2), shape(b3), shape(b4), shape(b5)]);
      setSpeechEnergy(Math.min(1, avg * 1.5));

      analyserRafRef.current = window.requestAnimationFrame(tick);
    };

    analyserRafRef.current = window.requestAnimationFrame(tick);
  }, [stopAnalyserLoop]);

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
    stopAnalyserLoop();
    setIsSpeaking(false);
  }, [stopAnalyserLoop]);

  const transitionToIndex = useCallback(
    (computeNextIndex: (currLen: number, prevIdx: number) => number) => {
      if (bumperTimerRef.current !== null) {
        window.clearTimeout(bumperTimerRef.current);
        bumperTimerRef.current = null;
      }
      stopAllSpeechAndTimers();
      setSegmentProgress(0);

      setPlaylist((curr) => {
        if (curr.length === 0) return curr;
        const targetIdx = computeNextIndex(curr.length, currentIndex);
        const nextItem = curr[targetIdx];
        setBumperCategory(nextItem?.category || 'Berita Terkini');
        setIsTransitioning(true);
        setCurrentIndex(targetIdx);

        bumperTimerRef.current = window.setTimeout(() => {
          setIsTransitioning(false);
          bumperTimerRef.current = null;
        }, BUMPER_DURATION_MS);

        return curr;
      });
    },
    [currentIndex, stopAllSpeechAndTimers]
  );

  const goNext = useCallback(() => {
    transitionToIndex((len, prev) => (prev + 1) % len);
  }, [transitionToIndex]);

  const goPrev = useCallback(() => {
    transitionToIndex((len, prev) => (prev - 1 + len) % len);
  }, [transitionToIndex]);

  useEffect(() => {
    return () => {
      if (bumperTimerRef.current !== null) {
        window.clearTimeout(bumperTimerRef.current);
      }
    };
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

  const startSpeechFallbackCadence = useCallback(() => {
    stopAnalyserLoop();
    const startMs = Date.now();
    const tick = () => {
      const t = (Date.now() - startMs) / 1000;
      // Natural syllable cadence simulation when browser Web Speech API has no audio stream node
      const pulse = Math.max(0, Math.sin(t * 9.5) * 0.4 + Math.cos(t * 4.2) * 0.35 + 0.25);
      setEqLevels([
        Math.min(1, 0.2 + pulse * 0.55),
        Math.min(1, 0.25 + pulse * 0.72),
        Math.min(1, 0.22 + pulse * 0.68),
        Math.min(1, 0.2 + pulse * 0.62),
        Math.min(1, 0.18 + pulse * 0.45),
      ]);
      setSpeechEnergy(pulse * 0.75);
      analyserRafRef.current = window.requestAnimationFrame(tick);
    };
    analyserRafRef.current = window.requestAnimationFrame(tick);
  }, [stopAnalyserLoop]);

  const speakWithWebSpeech = useCallback(
    (text: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setIsSpeaking(true);
        startSpeechFallbackCadence();
        startTimedProgression(FALLBACK_SPEECH_DURATION_MS);
        return;
      }

      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'id-ID';
        utterance.rate = 1.04;
        utterance.pitch =
          activePresenter.id === 'id-ID-RonnyPaslan'
            ? 0.92
            : 1.04;

        const voices = window.speechSynthesis.getVoices();
        const idVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('id'));
        if (idVoices.length > 0) {
          const preferMale =
            activePresenter.id === 'id-ID-RonnyPaslan';
          const matched =
            idVoices.find((v) =>
              preferMale
                ? /ardi|male|pria|andika/i.test(v.name)
                : /gadis|female|wanita|damayanti/i.test(v.name)
            ) || idVoices[0];
          utterance.voice = matched;
        }

        const estimatedMs = Math.max(18000, Math.min(48000, text.split(/\s+/).length * 400));
        const startedAt = Date.now();
        setSegmentProgress(0);
        progressRef.current = window.setInterval(() => {
          const pct = Math.min(98, ((Date.now() - startedAt) / estimatedMs) * 100);
          setSegmentProgress(pct);
        }, 250);

        utterance.onstart = () => {
          setIsSpeaking(true);
          startSpeechFallbackCadence();
        };
        utterance.onend = () => {
          setIsSpeaking(false);
          stopAnalyserLoop();
          setSegmentProgress(100);
          timerRef.current = window.setTimeout(() => goNext(), 600);
        };
        utterance.onerror = () => {
          setIsSpeaking(false);
          stopAnalyserLoop();
          startTimedProgression(FALLBACK_SPEECH_DURATION_MS);
        };

        setIsSpeaking(true);
        startSpeechFallbackCadence();
        window.speechSynthesis.speak(utterance);

        timerRef.current = window.setTimeout(() => {
          window.speechSynthesis.cancel();
          goNext();
        }, estimatedMs + 8000);
      } catch {
        startTimedProgression(FALLBACK_SPEECH_DURATION_MS);
      }
    },
    [
      activePresenter.id,
      goNext,
      startSpeechFallbackCadence,
      startTimedProgression,
      stopAnalyserLoop,
    ]
  );

  // Playback orchestration in AI Studio mode
  useEffect(() => {
    stopAllSpeechAndTimers();
    setSegmentProgress(0);

    if (settings.mode === 'hls' && settings.hlsUrl) {
      return;
    }
    if (!activeItem || isTransitioning) {
      return;
    }

    if (isMuted) {
      startTimedProgression(MUTED_SEGMENT_DURATION_MS);
      return () => {
        stopAllSpeechAndTimers();
      };
    }

    const resolvedAudioUrl = resolvePresenterAudioUrl(
      activeItem,
      activePresenter,
      settings.presenterVoice
    );

    if (resolvedAudioUrl) {
      const audio = audioRef.current;
      if (audio) {
        audio.crossOrigin = 'anonymous';
        audio.src = resolvedAudioUrl;
        audio.muted = false;

        const handleTimeUpdate = () => {
          if (audio.duration && Number.isFinite(audio.duration)) {
            setSegmentProgress(Math.min(100, (audio.currentTime / audio.duration) * 100));
          }
        };
        const handleEnded = () => {
          setIsSpeaking(false);
          stopAnalyserLoop();
          setSegmentProgress(100);
          timerRef.current = window.setTimeout(() => goNext(), 450);
        };
        const handleError = () => {
          const ronnyFallback = PRESENTER_PROFILES['id-ID-RonnyPaslan'].audioUrl;
          if (
            (settings.presenterVoice === 'id-ID-RonnyPaslan' || activePresenter.id === 'id-ID-RonnyPaslan') &&
            ronnyFallback &&
            !audio.src.endsWith(ronnyFallback)
          ) {
            audio.src = ronnyFallback;
            audio.play().catch(() => speakWithWebSpeech(activeItem.script));
            return;
          }
          speakWithWebSpeech(activeItem.script);
        };

        audio.addEventListener('timeupdate', handleTimeUpdate);
        audio.addEventListener('ended', handleEnded);
        audio.addEventListener('error', handleError);

        ensureAudioAnalyser();

        audio
          .play()
          .then(() => {
            setIsSpeaking(true);
            if (analyserRef.current) {
              startMp3AnalyserLoop();
            } else {
              startSpeechFallbackCadence();
            }
          })
          .catch(() => {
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
    ensureAudioAnalyser,
    goNext,
    isMuted,
    isTransitioning,
    settings.hlsUrl,
    settings.mode,
    speakWithWebSpeech,
    startMp3AnalyserLoop,
    startSpeechFallbackCadence,
    startTimedProgression,
    stopAllSpeechAndTimers,
    stopAnalyserLoop,
  ]);

  const handleToggleMute = () => {
    if (isMuted) {
      ensureAudioAnalyser();
    }
    setIsMuted((prev) => !prev);
  };

  const isHlsActive = settings.mode === 'hls' && Boolean(settings.hlsUrl.trim());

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

  const isActivelyTalking = isSpeaking && !isMuted && !isTransitioning && speechEnergy > 0.08;
  const presenterFrameScale = isActivelyTalking ? 1 + speechEnergy * 0.022 : 1;

  return (
    <main className="relative w-full h-full overflow-hidden bg-[#0B0F17] text-slate-50 select-none">
      {/* Hidden HTML5 audio element connected to Web Audio AnalyserNode */}
      <audio ref={audioRef} crossOrigin="anonymous" preload="auto" className="hidden" />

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
            decoding="async"
            onError={() => setImgFallbackIdx(currentIndex)}
            className={`w-full h-full object-cover animate-ken-burns transition-opacity duration-500 ${
              isTransitioning ? 'opacity-45' : 'opacity-100'
            }`}
          />
          {/* Subtle atmospheric scrims */}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F17]/90 via-transparent to-[#0B0F17]/40" />
        </div>
      )}

      {/* Top Overlay Bar: Compliance Badge (Top-Left) + Compact Live & WIB Clock (Top-Right) */}
      <div className="absolute top-0 inset-x-0 z-20 flex items-start justify-between gap-2 px-2.5 pt-2 sm:px-6 sm:pt-5 pointer-events-none">
        {/* Mandatory Permanent Dewan Pers Compliance Badge */}
        <div className="pointer-events-auto flex flex-col gap-0.5 sm:gap-1 min-w-0">
          <div className="inline-flex items-center gap-1.5 sm:gap-2 bg-[#0B0F17]/88 backdrop-blur-md border border-amber-500/45 px-1.5 py-0.5 sm:px-2.5 sm:py-1 rounded-sm">
            <span className="w-1.5 h-1.5 bg-[#F59E0B] shrink-0" aria-hidden="true" />
            <span className="font-mono text-[9px] sm:text-xs font-semibold tracking-wider text-amber-400 whitespace-nowrap">
              PRESENTER AI · SIARAN OTOMATIS
            </span>
          </div>
          <span className="hidden sm:inline text-[10px] font-medium text-slate-300/90 tracking-wide pl-0.5">
            Peraturan Dewan Pers No. 1 Tahun 2025 · PT Media Samudera Kepri
          </span>
        </div>

        {/* Compact Live & WIB Clock (offset from corner to avoid WordPress theme watermark) */}
        <div className="pointer-events-auto mt-0.5 mr-1 sm:mt-3 sm:mr-8 flex items-center gap-1.5 sm:gap-2.5 bg-[#0B0F17]/85 backdrop-blur-md border border-white/15 px-2 py-0.5 sm:px-3 sm:py-1.5 rounded-sm shrink-0">
          <span
            className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full bg-red-500 animate-pulse shrink-0"
            aria-hidden="true"
          />
          <span className="font-mono text-[9px] sm:text-xs font-semibold tracking-wider text-white whitespace-nowrap">
            {isHlsActive ? 'LIVE · HLS' : 'LIVE · AI STUDIO'}
          </span>
          <span className="text-white/25 text-[9px] sm:text-xs" aria-hidden="true">
            |
          </span>
          <span className="font-mono text-[9px] sm:text-xs text-amber-400 tabular-nums whitespace-nowrap">
            {nowWib} WIB
          </span>
        </div>
      </div>

      {/* 1.5s Studio News Bumper Overlay during segment transitions */}
      {!isHlsActive && isTransitioning && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none px-4"
        >
          <div className="bg-[#0B0F17]/92 backdrop-blur-md border border-amber-500/60 px-4 py-2.5 sm:px-6 sm:py-4 rounded-sm shadow-2xl flex items-center gap-2.5 sm:gap-3.5">
            <Radio className="w-4 h-4 sm:w-5 sm:h-5 text-[#F59E0B] animate-pulse shrink-0" />
            <div className="space-y-0.5">
              <p className="font-mono text-[9px] sm:text-[11px] font-semibold tracking-widest text-amber-400 uppercase">
                BERITA SELANJUTNYA
              </p>
              <p className="font-display text-sm sm:text-xl font-bold text-white uppercase tracking-wide">
                {bumperCategory || 'SAMUDERAKEPRI TV'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Audio-Reactive Presenter Studio PiP Overlay (compact w-16 on mobile, larger on desktop) */}
      {!isHlsActive && (
        <aside
          aria-label="Presenter Studio AI"
          style={{
            transform: `scale(${presenterFrameScale.toFixed(4)})`,
          }}
          className={`flex absolute right-2.5 bottom-[74px] sm:right-6 sm:bottom-40 md:bottom-44 z-20 flex-col w-16 sm:w-36 md:w-44 bg-[#0B0F17]/92 backdrop-blur-md rounded-sm overflow-hidden transition-[transform,border-color,box-shadow] duration-100 ${
            isActivelyTalking
              ? 'border border-[#F59E0B] shadow-[0_0_24px_rgba(245,158,11,0.3)]'
              : 'border border-amber-500/35 shadow-2xl'
          }`}
        >
          <div className="relative aspect-square w-full overflow-hidden bg-slate-900">
            <img
              src={activePresenter.portraitUrl}
              alt={`${activePresenter.displayName} — ${activePresenter.role}`}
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
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-transparent to-transparent" />

            {/* Real-Time Audio-Reactive Equalizer & Active Presenter Status */}
            <div className="absolute bottom-1 left-1.5 right-1.5 sm:bottom-2 sm:left-2.5 sm:right-2.5 flex items-end justify-between gap-1 sm:gap-2">
              <div className="min-w-0">
                <p className="font-display text-[9px] sm:text-xs font-bold text-white truncate">
                  {activePresenter.displayName}
                </p>
                <p className="hidden min-[480px]:block text-[9px] sm:text-[10px] text-amber-400 font-medium truncate">
                  {isTransitioning
                    ? 'Transisi Segmen'
                    : isMuted
                      ? 'Presenter AI'
                      : isActivelyTalking
                        ? 'Sedang Membacakan'
                        : isSpeaking
                          ? 'Jeda Napas'
                          : 'Presenter AI'}
                </p>
              </div>
              <div
                className="flex items-end gap-0.5 h-3 sm:h-5 shrink-0 pb-0.5"
                aria-hidden="true"
              >
                {eqLevels.map((lvl, idx) => (
                  <span
                    key={idx}
                    style={{
                      transform: `scaleY(${isSpeaking && !isMuted && !isTransitioning ? lvl.toFixed(3) : 0.16})`,
                    }}
                    className={`w-0.5 sm:w-1 h-full bg-[#F59E0B] rounded-t-xs origin-bottom transition-transform duration-75 ${
                      isSpeaking && !isMuted && !isTransitioning ? 'opacity-100' : 'opacity-35'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Compact Lower-Third (responsive mobile & narrow iframe) */}
      <section
        aria-label="Informasi Berita Terkini"
        className="absolute bottom-6 sm:bottom-9 inset-x-0 z-20 bg-gradient-to-t from-black/95 via-black/75 to-transparent pt-4 pb-1.5 px-2.5 sm:pt-6 sm:pb-2.5 sm:px-6"
      >
        <div className="space-y-1 sm:space-y-1.5 max-w-full">
          {/* Baris 1: Kategori, Indikator, Tanggal + Kontrol Mini sejajar kanan */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-[10px] sm:text-xs min-w-0">
              {!isHlsActive && activeItem ? (
                <>
                  <span className="bg-[#F59E0B] text-[#0B0F17] font-bold px-1.5 py-0.5 sm:px-2 uppercase tracking-wider text-[9px] sm:text-[11px] whitespace-nowrap">
                    {activeItem.category}
                  </span>
                  <span className="font-mono text-slate-200 tabular-nums whitespace-nowrap">
                    {String(currentIndex + 1).padStart(2, '0')}/
                    {String(playlist.length).padStart(2, '0')}
                  </span>
                  <span className="hidden min-[480px]:inline text-slate-500" aria-hidden="true">
                    ·
                  </span>
                  <span className="hidden min-[480px]:inline text-slate-300 whitespace-nowrap">
                    {formatShortDate(activeItem.publishedAt)}
                  </span>
                  <span className="hidden md:inline text-slate-500" aria-hidden="true">
                    ·
                  </span>
                  <span className="hidden md:inline text-amber-400/90 font-medium whitespace-nowrap">
                    {activePresenter.displayName}
                  </span>
                </>
              ) : (
                <>
                  <span className="bg-[#F59E0B] text-[#0B0F17] font-bold px-1.5 py-0.5 sm:px-2 uppercase tracking-wider text-[9px] sm:text-[11px] whitespace-nowrap">
                    {isHlsActive ? 'Siaran Langsung' : 'Studio Berita'}
                  </span>
                  <span className="text-slate-300 truncate">{settings.studioTagline}</span>
                </>
              )}
            </div>

            {/* Kontrol Mini Sejajar Kanan */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={isMuted ? 'Aktifkan Suara' : 'Bisukan Suara'}
                className={`inline-flex items-center gap-1 sm:gap-1.5 px-2 py-1 sm:px-2.5 text-[10px] sm:text-[11px] font-semibold rounded-sm transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isMuted
                    ? 'bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 animate-pulse'
                    : 'bg-white/15 text-white border border-white/15 hover:bg-white/25'
                }`}
              >
                {isMuted ? (
                  <>
                    <VolumeX className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0" />
                    <span className="min-[480px]:hidden">Suara</span>
                    <span className="hidden min-[480px]:inline">Aktifkan Suara</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0 text-[#F59E0B]" />
                    <span className="min-[480px]:hidden">Aktif</span>
                    <span className="hidden min-[480px]:inline">Suara Aktif</span>
                  </>
                )}
              </button>

              {!isHlsActive && playlist.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={goPrev}
                    aria-label="Berita Sebelumnya"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] sm:text-[11px] font-medium rounded-sm bg-white/10 text-slate-100 border border-white/10 hover:bg-white/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <SkipBack className="w-3 h-3 shrink-0" />
                    <span className="hidden sm:inline">Prev</span>
                  </button>
                  <button
                    type="button"
                    onClick={goNext}
                    aria-label="Berita Berikutnya"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] sm:text-[11px] font-medium rounded-sm bg-white/10 text-slate-100 border border-white/10 hover:bg-white/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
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
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] sm:text-[11px] font-medium rounded-sm bg-white/10 text-slate-200 border border-white/10 hover:text-white hover:bg-white/20 transition-colors whitespace-nowrap shrink-0"
                >
                  <span className="hidden min-[400px]:inline">Baca</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              )}

              {!isEmbedded && (
                <button
                  type="button"
                  onClick={onNavigateAdmin}
                  aria-label="Buka Panel Admin"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] sm:text-[11px] font-medium rounded-sm bg-white/10 text-slate-200 border border-white/10 hover:text-white hover:bg-white/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Settings className="w-3 h-3 shrink-0" />
                  <span className="hidden sm:inline">Admin</span>
                </button>
              )}
            </div>
          </div>

          {/* Baris 2: Judul Berita (maksimal 2 baris) */}
          <h1 className="font-display text-xs font-semibold sm:text-xl lg:text-2xl sm:font-bold text-white leading-snug text-balance line-clamp-2 pr-20 sm:pr-44 md:pr-52 max-w-5xl">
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

      {/* Pinned Running Text / Breaking News Ticker (24px on mobile, 36px on sm+) */}
      <footer
        aria-label="Berita Berjalan"
        className="absolute bottom-0 inset-x-0 z-30 h-6 sm:h-9 bg-[#0B0F17] border-t border-amber-500/40 flex items-center overflow-hidden"
      >
        <div className="h-full px-2 sm:px-3.5 bg-[#F59E0B] text-[#0B0F17] flex items-center shrink-0 font-display text-[9px] sm:text-xs font-extrabold tracking-wide uppercase whitespace-nowrap">
          {settings.tickerText.trim() ? 'BREAKING NEWS' : 'SAMUDERAKEPRI.CO.ID'}
        </div>
        <div className="flex-1 overflow-hidden relative h-full flex items-center">
          <div className="animate-ticker text-[10px] sm:text-sm font-medium text-slate-100 whitespace-nowrap">
            <span className="px-4 sm:px-6">{tickerSegments}</span>
            <span className="px-4 sm:px-6" aria-hidden="true">
              {tickerSegments}
            </span>
          </div>
        </div>
      </footer>
    </main>
  );
}
