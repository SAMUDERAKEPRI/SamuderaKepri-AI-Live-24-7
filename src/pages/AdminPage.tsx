import { FormEvent, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  Check,
  Copy,
  ExternalLink,
  LogOut,
  MonitorPlay,
  Play,
  Radio,
  Save,
  Settings,
  ShieldAlert,
  Smartphone,
  Square,
  Tv,
  Volume2,
} from 'lucide-react';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  checkIsAdmin,
  fetchBroadcastSettingsOnce,
  fetchYouTubeUploadsMap,
  googleProvider,
  saveBroadcastSettings,
  saveYouTubeShortsSettings,
  subscribeYouTubeDailyQuota,
  subscribeYouTubeShortsSettings,
  validateBroadcastSettingsInput,
} from '../lib/firebase';
import { getTodayWibDateKey } from '../lib/shortsMetadata';
import { loadStaticPlaylist } from '../lib/wordpress';
import { useAutoPublishShorts } from '../hooks/useAutoPublishShorts';
import {
  BROADCAST_LIMITS,
  BroadcastMode,
  BroadcastPlaylist,
  DEFAULT_BROADCAST_SETTINGS,
  PRESENTER_PROFILES,
  PresenterVoice,
  resolveActivePresenter,
  SinglePresenterVoice,
} from '../types/broadcast';
import {
  DEFAULT_YOUTUBE_SHORTS_SETTINGS,
  ShortsUploadStatus,
  YouTubeDailyQuotaRecord,
  YouTubeShortsSettings,
  YouTubeUploadRecord,
} from '../types/shorts';
import { YoutubeShortsSettingsPanel } from '../components/admin/YoutubeShortsSettingsPanel';
import {
  getShortsBadgeStyle,
  toSafeShortsDocId,
  YoutubeShortsTab,
} from '../components/admin/YoutubeShortsTab';

type AdminTab = 'tv' | 'shorts' | 'shorts_settings';

interface AdminPageProps {
  onNavigatePlayer: () => void;
  onNavigateShorts: () => void;
}

export function AdminPage({ onNavigatePlayer, onNavigateShorts }: AdminPageProps) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [authError, setAuthError] = useState<string>('');
  const [isSigningIn, setIsSigningIn] = useState(false);

  // Email/password login state
  const [showEmailLogin, setShowEmailLogin] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Form state for settings/ailive
  const [mode, setMode] = useState<BroadcastMode>(DEFAULT_BROADCAST_SETTINGS.mode);
  const [hlsUrl, setHlsUrl] = useState(DEFAULT_BROADCAST_SETTINGS.hlsUrl);
  const [tickerText, setTickerText] = useState(DEFAULT_BROADCAST_SETTINGS.tickerText);
  const [presenterVoice, setPresenterVoice] = useState<PresenterVoice>(
    DEFAULT_BROADCAST_SETTINGS.presenterVoice
  );
  const [presenterName, setPresenterName] = useState(DEFAULT_BROADCAST_SETTINGS.presenterName);
  const [studioTagline, setStudioTagline] = useState(DEFAULT_BROADCAST_SETTINGS.studioTagline);

  const [loadingSettings, setLoadingSettings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [playlist, setPlaylist] = useState<BroadcastPlaylist | null>(null);
  const [copiedEmbed, setCopiedEmbed] = useState(false);

  // Separate YouTube Shorts state (never mixed with TV 16:9 settings)
  const [activeTab, setActiveTab] = useState<AdminTab>('tv');
  const [shortsSettings, setShortsSettings] = useState<YouTubeShortsSettings>(
    DEFAULT_YOUTUBE_SHORTS_SETTINGS
  );
  const [uploadsMap, setUploadsMap] = useState<Record<string, YouTubeUploadRecord>>({});
  const todayWibKey = getTodayWibDateKey();
  const [dailyQuota, setDailyQuota] = useState<YouTubeDailyQuotaRecord>({
    dateWib: todayWibKey,
    count: 0,
    autoCount: 0,
    manualCount: 0,
    lastVideoId: '',
    lastNewsId: '',
  });
  const [savingAutoPilot, setSavingAutoPilot] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError('');
      if (nextUser) {
        const allowed = await checkIsAdmin(nextUser);
        setIsAdminUser(allowed);
      } else {
        setIsAdminUser(false);
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authReady || !isAdminUser) return;
    let cancelled = false;

    async function loadAdminData() {
      setLoadingSettings(true);
      try {
        const [currentSettings, currentPlaylist, currentUploads] = await Promise.all([
          fetchBroadcastSettingsOnce(),
          loadStaticPlaylist(),
          fetchYouTubeUploadsMap(),
        ]);
        if (cancelled) return;
        setMode(currentSettings.mode);
        setHlsUrl(currentSettings.hlsUrl);
        setTickerText(currentSettings.tickerText);
        setPresenterVoice(currentSettings.presenterVoice);
        setPresenterName(currentSettings.presenterName);
        setStudioTagline(currentSettings.studioTagline);
        setPlaylist(currentPlaylist);
        setUploadsMap(currentUploads);
      } catch (err) {
        if (!cancelled) {
          setSaveFeedback({
            type: 'error',
            message:
              err instanceof Error
                ? err.message
                : 'Gagal memuat konfigurasi dari Firestore.',
          });
        }
      } finally {
        if (!cancelled) setLoadingSettings(false);
      }
    }

    void loadAdminData();
    const unsubShortsSettings = subscribeYouTubeShortsSettings((next) => {
      if (!cancelled) setShortsSettings(next);
    });
    const unsubDailyQuota = subscribeYouTubeDailyQuota(todayWibKey, (nextQuota) => {
      if (!cancelled) setDailyQuota(nextQuota);
    });

    return () => {
      cancelled = true;
      unsubShortsSettings();
      unsubDailyQuota();
    };
  }, [authReady, isAdminUser, todayWibKey]);

  const handleUploadRecordSaved = (saved: YouTubeUploadRecord) => {
    setUploadsMap((prev) => ({
      ...prev,
      [saved.newsId]: saved,
    }));
  };

  const autoPipeline = useAutoPublishShorts({
    user,
    isAdminUser,
    playlist,
    shortsSettings,
    uploadsMap,
    dailyQuota,
    presenterVoice,
    presenterName,
    studioTickerText: tickerText,
    onUploadRecordSaved: handleUploadRecordSaved,
    onPlaylistRefreshed: (fresh) => setPlaylist(fresh),
  });

  const handleUpdateAutoPilot = async (
    patch: Partial<
      Pick<
        YouTubeShortsSettings,
        | 'autoPublishEnabled'
        | 'autoPrivacyStatus'
        | 'maxAutoPerDay'
        | 'autoOnlyLatestDate'
        | 'autoFilterMode'
        | 'autoMinPublishedDate'
      >
    >
  ) => {
    if (!user) return;
    const nextSettings: YouTubeShortsSettings = {
      ...shortsSettings,
      ...patch,
    };
    setShortsSettings(nextSettings);
    setSavingAutoPilot(true);
    try {
      await saveYouTubeShortsSettings(nextSettings, user);
    } finally {
      setSavingAutoPilot(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthError('');
    setIsSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Login Google dibatalkan atau gagal.'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleEmailSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setIsSigningIn(true);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('operation-not-allowed') || msg.includes('configuration-not-found')) {
        setAuthError(
          'Provider Email/Password belum diaktifkan di Firebase Console. Gunakan Masuk dengan Google atau aktifkan Email/Password di Authentication > Sign-in method.'
        );
      } else {
        setAuthError('Email atau kata sandi salah, atau akun tidak memiliki akses admin.');
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const [previewingVoice, setPreviewingVoice] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current = null;
      }
    };
  }, []);

  const toggleVoicePreview = (voiceKey: string, audioUrl?: string) => {
    if (!audioUrl) return;
    if (previewingVoice === voiceKey && previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.currentTime = 0;
      setPreviewingVoice(null);
      return;
    }
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
    }
    const audio = new Audio(audioUrl);
    previewAudioRef.current = audio;
    setPreviewingVoice(voiceKey);
    audio.onended = () => setPreviewingVoice(null);
    audio.onerror = () => setPreviewingVoice(null);
    audio.play().catch(() => setPreviewingVoice(null));
  };

  const handleVoiceChange = (voice: PresenterVoice) => {
    setPresenterVoice(voice);
    const trimmed = presenterName.trim();
    if (
      !trimmed ||
      trimmed === 'Gadis' ||
      trimmed === 'Ardi' ||
      trimmed === 'Ronny Paslan' ||
      trimmed === 'Gadis & Ardi'
    ) {
      if (voice === 'duo') {
        setPresenterName('Gadis & Ardi');
      } else {
        setPresenterName(PRESENTER_PROFILES[voice].name);
      }
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSaveFeedback(null);

    const candidate = {
      mode,
      hlsUrl: hlsUrl.trim(),
      tickerText: tickerText.trim(),
      presenterVoice,
      presenterName: presenterName.trim(),
      studioTagline: studioTagline.trim(),
    };

    const validationError = validateBroadcastSettingsInput(candidate);
    if (validationError) {
      setSaveFeedback({ type: 'error', message: validationError });
      return;
    }

    setSaving(true);
    try {
      await saveBroadcastSettings(candidate, user);
      setSaveFeedback({
        type: 'success',
        message: 'Pengaturan siaran tersimpan dan langsung aktif di layar pemutar.',
      });
    } catch (err) {
      setSaveFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal menyimpan pengaturan ke Firestore.',
      });
    } finally {
      setSaving(false);
    }
  };

  const embedOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://com-samuderakepri.web.app';
  const embedSnippet = `<div style="position:relative;padding-bottom:56.25%;height:0;overflow:hidden;border-radius:6px;background:#0B0F17;">
  <iframe
    src="${embedOrigin}/"
    title="SamuderaKepri AI Live 24/7"
    style="position:absolute;top:0;left:0;width:100%;height:100%;border:0;"
    allow="autoplay; encrypted-media; picture-in-picture"
    allowfullscreen
    loading="lazy">
  </iframe>
</div>`;

  const handleCopyEmbed = async () => {
    try {
      await navigator.clipboard.writeText(embedSnippet);
      setCopiedEmbed(true);
      window.setTimeout(() => setCopiedEmbed(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col">
      {/* Clean 3-Zone Top Bar Contract */}
      <header className="border-b border-white/10 bg-[#0B0F17]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={onNavigatePlayer}
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer hover:text-amber-400 transition-colors"
          >
            SamuderaKepri Studio
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300">
            <a
              href="#pengaturan"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Pengaturan
            </a>
            <a
              href="#antrean"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Antrean Berita
            </a>
            <a
              href="#embed"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Embed WordPress
            </a>
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onNavigateShorts}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded border border-sky-400/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Smartphone className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">Preview /shorts 9:16</span>
              <span className="sm:hidden">Shorts</span>
            </button>
            <button
              type="button"
              onClick={onNavigatePlayer}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MonitorPlay className="w-4 h-4 shrink-0" />
              <span>Lihat Layar TV 16:9</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8">
        {!authReady ? (
          <div className="py-24 text-center text-sm text-slate-400">
            Memeriksa sesi autentikasi studio...
          </div>
        ) : !user ? (
          <section className="max-w-md mx-auto mt-10 border border-white/10 bg-[#111827] rounded-lg p-6 sm:p-8 space-y-6">
            <div className="space-y-2">
              <h1 className="font-display text-2xl font-bold text-white">
                Masuk Panel Admin Siaran
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">
                Kelola breaking news ticker, suara presenter AI, atau stream HLS eksternal untuk SamuderaKepri AI Live 24/7.
              </p>
            </div>

            {authError && (
              <div className="p-3.5 rounded border border-red-500/35 bg-red-950/40 text-xs text-red-200 leading-relaxed">
                {authError}
              </div>
            )}

            <div className="space-y-3">
              <button
                type="button"
                disabled={isSigningIn}
                onClick={handleGoogleSignIn}
                className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <Tv className="w-4 h-4 shrink-0" />
                <span>{isSigningIn ? 'Memproses...' : 'Masuk dengan Google Admin'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowEmailLogin((v) => !v)}
                className="w-full py-2 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
              >
                {showEmailLogin
                  ? 'Sembunyikan Login Email & Kata Sandi'
                  : 'Atau masuk menggunakan Email & Kata Sandi'}
              </button>
            </div>

            {showEmailLogin && (
              <form onSubmit={handleEmailSignIn} className="pt-4 border-t border-white/10 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="admin-email" className="block text-xs font-medium text-slate-300">
                    Email Admin
                  </label>
                  <input
                    id="admin-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@samuderakepri.co.id"
                    className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-[#F59E0B]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="admin-password" className="block text-xs font-medium text-slate-300">
                    Kata Sandi
                  </label>
                  <input
                    id="admin-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan kata sandi"
                    className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-[#F59E0B]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSigningIn}
                  className="w-full px-4 py-2 text-sm font-semibold rounded border border-white/20 bg-white/5 text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Masuk dengan Email
                </button>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Catatan: Login Google aktif otomatis. Jika ingin menggunakan Email/Password, aktifkan metode Email/Password pada Firebase Console &rarr; Authentication &rarr; Sign-in method.
                </p>
              </form>
            )}
          </section>
        ) : !isAdminUser ? (
          <section className="max-w-md mx-auto mt-10 border border-red-500/30 bg-[#111827] rounded-lg p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-red-400">
              <ShieldAlert className="w-5 h-5 shrink-0" />
              <h1 className="font-display text-lg font-bold text-white">
                Akses Studio Ditolak
              </h1>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">
              Akun <span className="font-mono text-white">{user.email}</span> tidak terdaftar dalam daftar administrator SamuderaKepri TV ({BOOTSTRAPPED_ADMIN_EMAIL} atau koleksi <span className="font-mono">admins</span>).
            </p>
            <button
              type="button"
              onClick={() => void signOut(auth)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded border border-white/15 bg-white/5 text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Keluar & Ganti Akun</span>
            </button>
          </section>
        ) : (
          <div className="space-y-8">
            {/* Authenticated Admin Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-6">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-white text-balance">
                  Kontrol Siaran SamuderaKepri AI Live 24/7
                </h1>
                <p className="text-sm text-slate-300 mt-1">
                  Terhubung sebagai <span className="font-mono text-amber-400">{user.email}</span> · Firebase Spark Plan
                </p>
              </div>
              <button
                type="button"
                onClick={() => void signOut(auth)}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 transition-colors cursor-pointer self-start sm:self-auto whitespace-nowrap"
              >
                <LogOut className="w-4 h-4" />
                <span>Keluar</span>
              </button>
            </div>

            {/* Strict Anti-Mixing Mode Tabs */}
            <div
              role="tablist"
              aria-label="Navigasi Mode Siaran Admin"
              className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-1.5 rounded-lg border border-white/10 bg-[#111827]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'tv'}
                onClick={() => setActiveTab('tv')}
                className={`flex items-center justify-between gap-2 px-4 py-3 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                  activeTab === 'tv'
                    ? 'bg-[#F59E0B] text-[#0B0F17] shadow-sm'
                    : 'bg-[#0B0F17] text-slate-300 hover:text-white border border-white/10'
                }`}
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <Tv className="w-4 h-4 shrink-0" />
                  <span>📺 Siaran TV 16:9 (Landscape)</span>
                </span>
                <span
                  className={`px-2 py-0.5 text-[10px] font-mono rounded shrink-0 ${
                    activeTab === 'tv'
                      ? 'bg-[#0B0F17]/20 text-[#0B0F17]'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  16:9
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'shorts'}
                onClick={() => setActiveTab('shorts')}
                className={`flex items-center justify-between gap-2 px-4 py-3 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                  activeTab === 'shorts'
                    ? 'bg-sky-500 text-slate-950 shadow-sm'
                    : 'bg-[#0B0F17] text-slate-300 hover:text-white border border-white/10'
                }`}
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <Smartphone className="w-4 h-4 shrink-0" />
                  <span>📱 YouTube Shorts 9:16 (Vertikal)</span>
                </span>
                <span
                  className={`px-2 py-0.5 text-[10px] font-mono rounded shrink-0 ${
                    activeTab === 'shorts'
                      ? 'bg-slate-950/20 text-slate-950'
                      : 'bg-sky-500/15 text-sky-300'
                  }`}
                >
                  9:16
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'shorts_settings'}
                onClick={() => setActiveTab('shorts_settings')}
                className={`flex items-center justify-between gap-2 px-4 py-3 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                  activeTab === 'shorts_settings'
                    ? 'bg-emerald-500 text-slate-950 shadow-sm'
                    : 'bg-[#0B0F17] text-slate-300 hover:text-white border border-white/10'
                }`}
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <Settings className="w-4 h-4 shrink-0" />
                  <span>⚙️ Pengaturan Shorts</span>
                </span>
                <span
                  className={`px-2 py-0.5 text-[10px] font-mono rounded shrink-0 ${
                    activeTab === 'shorts_settings'
                      ? 'bg-slate-950/20 text-slate-950'
                      : shortsSettings.enabled
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-white/10 text-slate-400'
                  }`}
                >
                  {shortsSettings.enabled ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>

            {activeTab === 'shorts' && (
              <YoutubeShortsTab
                user={user}
                playlist={playlist}
                shortsSettings={shortsSettings}
                uploadsMap={uploadsMap}
                dailyQuota={dailyQuota}
                autoPipeline={autoPipeline}
                savingAutoPilot={savingAutoPilot}
                onUpdateAutoPilot={handleUpdateAutoPilot}
                presenterVoice={presenterVoice}
                presenterName={presenterName}
                studioTickerText={tickerText}
                onUploadRecordSaved={handleUploadRecordSaved}
                onOpenSettingsTab={() => setActiveTab('shorts_settings')}
                onNavigateShorts={onNavigateShorts}
              />
            )}

            {activeTab === 'shorts_settings' && (
              <YoutubeShortsSettingsPanel
                user={user}
                settings={shortsSettings}
                onSettingsUpdated={(next) => setShortsSettings(next)}
              />
            )}

            {activeTab === 'tv' && (
              <div className="space-y-10">
                {/* Settings Form */}
                <section id="pengaturan" className="grid grid-cols-1 lg:grid-cols-12 gap-8">
                  <div className="lg:col-span-7 space-y-6">
                <form
                  onSubmit={handleSave}
                  className="border border-white/10 bg-[#111827] rounded-lg p-6 space-y-6"
                >
                  <div className="flex items-center justify-between border-b border-white/10 pb-4">
                    <div>
                      <h2 className="font-display text-lg font-bold text-white">
                        Pengaturan Siaran Langsung
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Dokumen Firestore <span className="font-mono">settings/ailive</span>
                      </p>
                    </div>
                    {loadingSettings && (
                      <span className="text-xs font-mono text-amber-400">Memuat...</span>
                    )}
                  </div>

                  {/* Mode Siaran */}
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                      Mode Tayangan Utama
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-1 bg-[#0B0F17] rounded-md border border-white/10">
                      <button
                        type="button"
                        onClick={() => setMode('ai_studio')}
                        className={`px-3 py-2 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
                          mode === 'ai_studio'
                            ? 'bg-[#F59E0B] text-[#0B0F17]'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Studio Presenter AI (Gratis)
                      </button>
                      <button
                        type="button"
                        onClick={() => setMode('hls')}
                        className={`px-3 py-2 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
                          mode === 'hls'
                            ? 'bg-[#F59E0B] text-[#0B0F17]'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Stream HLS (.m3u8) Eksternal
                      </button>
                    </div>
                  </div>

                  {/* Presenter Voice Selector */}
                  <div className="space-y-2.5">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                      Suara & Karakter Presenter AI
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {(Object.keys(PRESENTER_PROFILES) as SinglePresenterVoice[]).map(
                        (voiceKey) => {
                          const profile = PRESENTER_PROFILES[voiceKey];
                          const selected = presenterVoice === voiceKey;
                          const isPreviewing = previewingVoice === voiceKey;
                          return (
                            <div
                              key={voiceKey}
                              onClick={() => handleVoiceChange(voiceKey)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  handleVoiceChange(voiceKey);
                                }
                              }}
                              className={`flex items-center gap-3 p-3 rounded-md border text-left transition-colors cursor-pointer ${
                                selected
                                  ? 'border-[#F59E0B] bg-amber-500/10'
                                  : 'border-white/10 bg-[#0B0F17] hover:border-white/25'
                              }`}
                            >
                              <img
                                src={profile.portraitUrl}
                                alt={profile.name}
                                decoding="async"
                                onError={(e) => {
                                  if (profile.fallbackPortraitUrl && e.currentTarget.src !== profile.fallbackPortraitUrl) {
                                    e.currentTarget.src = profile.fallbackPortraitUrl;
                                  }
                                }}
                                className="w-11 h-11 rounded object-cover shrink-0 border border-white/10"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="font-display text-sm font-bold text-white truncate">
                                  {profile.name}
                                </p>
                                <p className="font-mono text-[10px] text-slate-400 truncate">
                                  {profile.id}
                                </p>
                              </div>
                              {profile.audioUrl && (
                                <button
                                  type="button"
                                  title={isPreviewing ? 'Hentikan pratinjau suara' : 'Putar sampel suara'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleVoicePreview(voiceKey, profile.audioUrl);
                                  }}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium border transition-colors shrink-0 ${
                                    isPreviewing
                                      ? 'border-amber-400 bg-amber-500/20 text-amber-300'
                                      : 'border-white/15 bg-white/5 text-slate-300 hover:border-white/30 hover:text-white'
                                  }`}
                                >
                                  {isPreviewing ? (
                                    <Square className="w-3 h-3 fill-current" />
                                  ) : (
                                    <Volume2 className="w-3 h-3" />
                                  )}
                                  <span>{isPreviewing ? 'Stop' : 'Sampel'}</span>
                                </button>
                              )}
                            </div>
                          );
                        }
                      )}

                      <button
                        type="button"
                        onClick={() => handleVoiceChange('duo')}
                        className={`flex items-center gap-3 p-3 rounded-md border text-left transition-colors cursor-pointer ${
                          presenterVoice === 'duo'
                            ? 'border-[#F59E0B] bg-amber-500/10'
                            : 'border-white/10 bg-[#0B0F17] hover:border-white/25'
                        }`}
                      >
                        <div className="flex -space-x-2.5 shrink-0">
                          <img
                            src={PRESENTER_PROFILES['id-ID-GadisNeural'].portraitUrl}
                            alt="Gadis"
                            decoding="async"
                            className="w-9 h-9 rounded-full object-cover border border-[#0B0F17]"
                          />
                          <img
                            src={PRESENTER_PROFILES['id-ID-RonnyPaslan'].portraitUrl}
                            alt="Ronny Paslan"
                            decoding="async"
                            className="w-9 h-9 rounded-full object-cover border border-[#0B0F17]"
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="font-display text-sm font-bold text-white truncate">
                            Duo Bergantian
                          </p>
                          <p className="text-[11px] text-slate-400 truncate">
                            Gadis & Ronny Paslan
                          </p>
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Presenter Name & Studio Tagline */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label htmlFor="presenter-name" className="block text-xs font-medium text-slate-300">
                        Nama Presenter di Layar
                      </label>
                      <input
                        id="presenter-name"
                        type="text"
                        required
                        minLength={BROADCAST_LIMITS.presenterNameMinLength}
                        maxLength={BROADCAST_LIMITS.presenterNameMaxLength}
                        value={presenterName}
                        onChange={(e) => setPresenterName(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-[#F59E0B]"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="studio-tagline" className="block text-xs font-medium text-slate-300">
                        Tagline Studio
                      </label>
                      <input
                        id="studio-tagline"
                        type="text"
                        maxLength={BROADCAST_LIMITS.studioTaglineMaxLength}
                        value={studioTagline}
                        onChange={(e) => setStudioTagline(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-[#F59E0B]"
                      />
                    </div>
                  </div>

                  {/* Breaking News Ticker */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="ticker-text" className="block text-xs font-medium text-slate-300">
                        Breaking News Ticker Tambahan (Opsional)
                      </label>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {tickerText.length}/{BROADCAST_LIMITS.tickerTextMaxLength}
                      </span>
                    </div>
                    <textarea
                      id="ticker-text"
                      rows={3}
                      maxLength={BROADCAST_LIMITS.tickerTextMaxLength}
                      value={tickerText}
                      onChange={(e) => setTickerText(e.target.value)}
                      placeholder="Contoh: Ikuti liputan khusus maritim Kepulauan Riau hari ini hanya di SamuderaKepri TV."
                      className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-[#F59E0B]"
                    />
                  </div>

                  {/* HLS Stream URL */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="hls-url" className="block text-xs font-medium text-slate-300">
                        URL Stream HLS (.m3u8) Opsional
                      </label>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {hlsUrl.length}/{BROADCAST_LIMITS.hlsUrlMaxLength}
                      </span>
                    </div>
                    <input
                      id="hls-url"
                      type="url"
                      maxLength={BROADCAST_LIMITS.hlsUrlMaxLength}
                      value={hlsUrl}
                      onChange={(e) => setHlsUrl(e.target.value)}
                      placeholder="https://stream.samuderakepri.net/live/index.m3u8"
                      className="w-full px-3 py-2 font-mono text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-[#F59E0B]"
                    />
                    <p className="text-[11px] text-slate-400">
                      Diputar oleh <span className="font-mono">hls.js</span> hanya jika mode tayangan dipilih ke Stream HLS (.m3u8).
                    </p>
                  </div>

                  {saveFeedback && (
                    <div
                      role="status"
                      className={`p-3 rounded border text-xs leading-relaxed ${
                        saveFeedback.type === 'success'
                          ? 'border-emerald-500/35 bg-emerald-950/35 text-emerald-200'
                          : 'border-red-500/35 bg-red-950/35 text-red-200'
                      }`}
                    >
                      {saveFeedback.message}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-3 pt-2">
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Save className="w-4 h-4 shrink-0" />
                      <span>{saving ? 'Menyimpan...' : 'Simpan Pengaturan'}</span>
                    </button>
                  </div>
                </form>
              </div>

              {/* Right Column: Embed Code + Automation Status */}
              <div className="lg:col-span-5 space-y-6">
                <section
                  id="embed"
                  className="border border-white/10 bg-[#111827] rounded-lg p-6 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-lg font-bold text-white">
                      Embed WordPress
                    </h2>
                    <button
                      type="button"
                      onClick={handleCopyEmbed}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 transition-colors cursor-pointer"
                    >
                      {copiedEmbed ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Disalin</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Salin Kode</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Tempelkan kode HTML berikut pada blok Custom HTML WordPress di{' '}
                    <span className="font-mono text-amber-400">samuderakepri.net</span>. Kebijakan{' '}
                    <span className="font-mono">frame-ancestors</span> sudah dikonfigurasi di{' '}
                    <span className="font-mono">firebase.json</span>.
                  </p>
                  <pre className="p-3.5 rounded bg-[#0B0F17] border border-white/10 font-mono text-[11px] text-slate-200 overflow-x-auto leading-relaxed">
                    {embedSnippet}
                  </pre>
                </section>

                <section className="border border-white/10 bg-[#111827] rounded-lg p-6 space-y-3">
                  <div className="flex items-center gap-2 text-amber-400">
                    <Radio className="w-4 h-4 shrink-0" />
                    <h2 className="font-display text-base font-bold text-white">
                      Otomatisasi GitHub Actions (100% Gratis)
                    </h2>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Workflow <span className="font-mono text-slate-100">.github/workflows/auto-broadcast.yml</span> berjalan tiap jam untuk mengambil 8 berita terbaru samuderakepri.co.id, menghasilkan audio <span className="font-mono">edge-tts</span> ke <span className="font-mono">public/broadcast/</span>, dan deploy otomatis ke Firebase Hosting Spark.
                  </p>
                  <p className="text-xs text-slate-400">
                    Suara presenter yang Anda simpan di sini otomatis dibaca oleh skrip GitHub Actions setiap jam (<span className="font-mono text-slate-200">duo</span>, <span className="font-mono text-slate-200">id-ID-GadisNeural</span>, atau <span className="font-mono text-slate-200">id-ID-ArdiNeural</span>).
                  </p>
                </section>
              </div>
            </section>

            {/* Current Broadcast Queue */}
            <section
              id="antrean"
              className="border border-white/10 bg-[#111827] rounded-lg overflow-hidden"
            >
              <div className="p-6 border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">
                    Antrean Siaran Saat Ini
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Sumber: <span className="font-mono">/broadcast/playlist.json</span>
                    {playlist?.generatedAt ? ` · Diperbarui ${playlist.generatedAt}` : ''}
                  </p>
                </div>
                <span className="font-mono text-xs text-amber-400 tabular-nums">
                  {playlist?.items.length ?? 0} Segmen Berita
                </span>
              </div>

              {!playlist || playlist.items.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  Belum ada item antrean di <span className="font-mono">/broadcast/playlist.json</span>.
                </div>
              ) : (
                <div className="divide-y divide-white/10">
                  {playlist.items.map((item, idx) => {
                    const segPresenter = resolveActivePresenter(
                      item,
                      idx,
                      presenterVoice,
                      presenterName
                    );
                    const shortsDocId = toSafeShortsDocId(item.id);
                    const shortsStatus: ShortsUploadStatus =
                      uploadsMap[shortsDocId]?.status ?? 'Belum Siap';
                    return (
                      <div
                        key={item.id}
                        className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors"
                      >
                        <div className="flex items-start gap-4 min-w-0">
                          <span className="font-mono text-xs font-semibold text-amber-400 tabular-nums pt-0.5 shrink-0">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <div className="min-w-0 space-y-1.5">
                            <h3 className="text-sm font-semibold text-white leading-snug">
                              {item.title}
                            </h3>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                              <span>{item.category}</span>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-400 font-medium">
                                {segPresenter.displayName} ({segPresenter.id})
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <span
                                className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${
                                  item.audioUrl
                                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                                    : 'border-white/15 bg-white/5 text-slate-300'
                                }`}
                              >
                                TV 16:9: {item.audioUrl ? 'MP3 edge-tts Siap' : 'Fallback Web Speech'}
                              </span>
                              <span
                                className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${getShortsBadgeStyle(
                                  shortsStatus
                                )}`}
                              >
                                Shorts 9:16: {shortsStatus}
                              </span>
                            </div>
                          </div>
                        </div>

                        <a
                          href={item.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-amber-400 transition-colors shrink-0 self-start sm:self-center"
                        >
                          <span>Buka Sumber</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
