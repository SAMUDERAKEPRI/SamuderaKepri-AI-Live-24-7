import { FormEvent, useEffect, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Activity,
  CheckCircle2,
  RefreshCw,
  Save,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  fetchYouTubeShortsSettingsOnce,
  saveYouTubeShortsSettings,
  validateYouTubeShortsSettingsInput,
} from '../../lib/firebase';
import {
  BackendCheckResult,
  checkShortsBackendHealth,
  getTodayWibDateKey,
} from '../../lib/shortsMetadata';
import {
  AutoFilterMode,
  AutoPrivacyStatus,
  SHORTS_LIMITS,
  ShortsProcessingMode,
  YouTubePrivacyStatus,
  YouTubeShortsSettings,
} from '../../types/shorts';

interface YoutubeShortsSettingsPanelProps {
  user: User;
  settings: YouTubeShortsSettings;
  onSettingsUpdated: (next: YouTubeShortsSettings) => void;
}

export function YoutubeShortsSettingsPanel({
  user,
  settings,
  onSettingsUpdated,
}: YoutubeShortsSettingsPanelProps) {
  const [form, setForm] = useState<YouTubeShortsSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [checkingBackend, setCheckingBackend] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [backendResult, setBackendResult] = useState<BackendCheckResult | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const handleReload = async () => {
    setReloading(true);
    setFeedback(null);
    try {
      const fresh = await fetchYouTubeShortsSettingsOnce();
      setForm(fresh);
      onSettingsUpdated(fresh);
      setFeedback({
        type: 'success',
        message: 'Pengaturan YouTube Shorts berhasil dimuat ulang dari Firestore.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal memuat ulang pengaturan Shorts dari Firestore.',
      });
    } finally {
      setReloading(false);
    }
  };

  const handleCheckBackend = async () => {
    setCheckingBackend(true);
    setBackendResult(null);
    try {
      const idToken = await user.getIdToken();
      const result = await checkShortsBackendHealth(form.uploadApiUrl, idToken);
      setBackendResult(result);
    } catch (err) {
      setBackendResult({
        ok: false,
        statusUrl: form.uploadApiUrl,
        message:
          err instanceof Error
            ? err.message
            : 'Gagal memperoleh token sesi untuk mengecek koneksi backend.',
      });
    } finally {
      setCheckingBackend(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const candidate: YouTubeShortsSettings = {
      ...form,
      channelHandle: form.channelHandle.trim(),
      playlistName: form.playlistName.trim(),
      playlistId: form.playlistId.trim(),
      dailyQuotaLimit: Math.trunc(Number(form.dailyQuotaLimit) || 5),
      maxAutoPerDay: Math.trunc(Number(form.maxAutoPerDay) || 5),
      autoMinPublishedDate: (form.autoMinPublishedDate || '').trim(),
      maxDurationSec: Math.trunc(Number(form.maxDurationSec) || 60),
      defaultHashtags: form.defaultHashtags.trim(),
      defaultTags: form.defaultTags.trim(),
      descriptionFooter: form.descriptionFooter.trim(),
      uploadApiUrl: form.uploadApiUrl.trim(),
    };

    const validationError = validateYouTubeShortsSettingsInput(candidate);
    if (validationError) {
      setFeedback({ type: 'error', message: validationError });
      return;
    }

    setSaving(true);
    try {
      await saveYouTubeShortsSettings(candidate, user);
      onSettingsUpdated(candidate);
      setFeedback({
        type: 'success',
        message:
          'Pengaturan YouTube Shorts tersimpan di Firestore (settings/youtube_shorts) dan langsung diterapkan ke tab Shorts.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Gagal menyimpan pengaturan YouTube Shorts.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="border border-white/10 bg-[#111827] rounded-lg p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h2 className="font-display text-lg font-bold text-white">
              Pengaturan YouTube Shorts (9:16 Vertikal)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Dokumen Firestore terpisah <span className="font-mono text-sky-400">settings/youtube_shorts</span> · Tidak memengaruhi siaran TV 16:9
            </p>
          </div>
          <button
            type="button"
            disabled={reloading}
            onClick={handleReload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-60 transition-colors cursor-pointer self-start sm:self-auto whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`} />
            <span>{reloading ? 'Memuat...' : 'Muat Ulang'}</span>
          </button>
        </div>

        {/* Saklar Utama */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="p-4 rounded-md border border-white/10 bg-[#0B0F17] flex items-start justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-white">
                Aktifkan Fitur Upload YouTube Shorts
              </p>
              <p className="text-xs text-slate-400 leading-relaxed">
                Saklar utama pengiriman video vertikal 9:16 dari panel Admin ke backend relayer.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.enabled}
              onClick={() => setForm((prev) => ({ ...prev, enabled: !prev.enabled }))}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                form.enabled ? 'bg-emerald-500' : 'bg-slate-700'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  form.enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="p-4 rounded-md border border-white/10 bg-[#0B0F17] space-y-2">
            <label
              htmlFor="shorts-processing-mode"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-300"
            >
              Mode Pemrosesan Antrean
            </label>
            <select
              id="shorts-processing-mode"
              value={form.processingMode}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  processingMode: e.target.value as ShortsProcessingMode,
                }))
              }
              className="w-full px-3 py-2 text-sm bg-[#111827] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
            >
              <option value="manual_approval">Manual Approval (Admin klik kirim manual)</option>
              <option value="queue_ready">Queue Ready (Siap review otomatis di antrean)</option>
            </select>
          </div>
        </div>

        {/* Auto-Pilot Mirror Controls */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 rounded-md border border-white/10 bg-[#0B0F17]">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-white">Auto-Pilot Shorts (ON/OFF)</p>
              <p className="text-[11px] text-slate-400">Otomatis render &amp; kirim berita baru</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.autoPublishEnabled}
              onClick={() =>
                setForm((prev) => ({ ...prev, autoPublishEnabled: !prev.autoPublishEnabled }))
              }
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                form.autoPublishEnabled ? 'bg-emerald-500' : 'bg-slate-700'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  form.autoPublishEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="space-y-1">
            <label htmlFor="settings-auto-privacy" className="block text-[11px] font-medium text-slate-300">
              Privasi Auto-Publish
            </label>
            <select
              id="settings-auto-privacy"
              value={form.autoPrivacyStatus}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  autoPrivacyStatus: e.target.value as AutoPrivacyStatus,
                }))
              }
              className="w-full px-2.5 py-1.5 text-xs bg-[#111827] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
            >
              <option value="unlisted">Unlisted</option>
              <option value="public">Public (Langsung Tayang)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="settings-max-auto" className="block text-[11px] font-medium text-slate-300">
              Maks. Auto-Publish / Hari (1–6)
            </label>
            <input
              id="settings-max-auto"
              type="number"
              min={SHORTS_LIMITS.dailyQuotaMin}
              max={SHORTS_LIMITS.dailyQuotaMax}
              value={form.maxAutoPerDay}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  maxAutoPerDay: Math.min(
                    SHORTS_LIMITS.dailyQuotaMax,
                    Math.max(SHORTS_LIMITS.dailyQuotaMin, Number(e.target.value) || 1)
                  ),
                }))
              }
              className="w-full px-2.5 py-1.5 font-mono text-xs bg-[#111827] border border-white/15 rounded text-white tabular-nums focus:outline-none focus:border-sky-400"
            />
          </div>

          <div className="md:col-span-3 pt-3 border-t border-white/10 grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.autoOnlyLatestDate}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    autoOnlyLatestDate: e.target.checked,
                  }))
                }
                className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#111827] text-emerald-500"
              />
              <span className="leading-snug">
                <strong className="text-white block">Hanya Proses Berita Terbaru</strong>
                <span className="text-[11px] text-slate-400">
                  Jika tidak ada berita terbaru sesuai aturan, video tidak dibuat agar bebas duplikat.
                </span>
              </span>
            </label>

            <div className="space-y-1">
              <label htmlFor="settings-auto-filter-mode" className="block text-[11px] font-medium text-slate-300">
                Aturan Tanggal Terbaru
              </label>
              <select
                id="settings-auto-filter-mode"
                disabled={!form.autoOnlyLatestDate}
                value={form.autoFilterMode}
                onChange={(e) => {
                  const nextMode = e.target.value as AutoFilterMode;
                  setForm((prev) => ({
                    ...prev,
                    autoFilterMode: nextMode,
                    autoMinPublishedDate:
                      nextMode === 'after_date' && !prev.autoMinPublishedDate
                        ? getTodayWibDateKey()
                        : prev.autoMinPublishedDate,
                  }));
                }}
                className="w-full px-2.5 py-1.5 text-xs bg-[#111827] border border-white/15 rounded text-white disabled:opacity-50 focus:outline-none focus:border-sky-400"
              >
                <option value="today_wib">Hanya Berita Hari Ini (WIB)</option>
                <option value="after_date">Sejak Tanggal Mulai (Cutoff WIB)</option>
                <option value="newest_only">Hanya 1 Berita Paling Baru</option>
              </select>
            </div>

            {form.autoOnlyLatestDate && form.autoFilterMode === 'after_date' ? (
              <div className="space-y-1">
                <label htmlFor="settings-auto-min-date" className="block text-[11px] font-medium text-slate-300">
                  Tanggal Mulai Proses (WIB)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="settings-auto-min-date"
                    type="date"
                    value={form.autoMinPublishedDate}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        autoMinPublishedDate: e.target.value,
                      }))
                    }
                    className="flex-1 px-2.5 py-1.5 font-mono text-xs bg-[#111827] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        autoMinPublishedDate: getTodayWibDateKey(),
                      }))
                    }
                    className="px-2.5 py-1.5 text-[11px] font-semibold rounded border border-sky-400/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 cursor-pointer whitespace-nowrap"
                  >
                    Hari Ini
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-slate-400 bg-[#111827] border border-white/10 rounded px-3 py-2">
                {form.autoOnlyLatestDate
                  ? form.autoFilterMode === 'today_wib'
                    ? `Aktif: Hanya tanggal ${getTodayWibDateKey()} WIB`
                    : 'Aktif: Hanya 1 artikel terbaru di playlist'
                  : 'Filter tanggal dinonaktifkan (semua berita belum tayang diproses)'}
              </div>
            )}
          </div>
        </div>

        {/* Identitas Channel & Playlist */}
        <div className="space-y-4 pt-2 border-t border-white/10">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Identitas Channel & Playlist (Publik / Non-Secret)
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="shorts-channel-handle" className="block text-xs font-medium text-slate-300">
                Handle Channel YouTube
              </label>
              <input
                id="shorts-channel-handle"
                type="text"
                required
                maxLength={SHORTS_LIMITS.channelHandleMaxLength}
                value={form.channelHandle}
                onChange={(e) => setForm((prev) => ({ ...prev, channelHandle: e.target.value }))}
                placeholder="@samuderakepriTV"
                className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="shorts-playlist-name" className="block text-xs font-medium text-slate-300">
                Nama Playlist Shorts
              </label>
              <input
                id="shorts-playlist-name"
                type="text"
                required
                maxLength={SHORTS_LIMITS.playlistNameMaxLength}
                value={form.playlistName}
                onChange={(e) => setForm((prev) => ({ ...prev, playlistName: e.target.value }))}
                placeholder="Live AI Berita"
                className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="shorts-playlist-id" className="block text-xs font-medium text-slate-300">
                Playlist ID YouTube (Opsional)
              </label>
              <input
                id="shorts-playlist-id"
                type="text"
                maxLength={SHORTS_LIMITS.playlistIdMaxLength}
                value={form.playlistId}
                onChange={(e) => setForm((prev) => ({ ...prev, playlistId: e.target.value }))}
                placeholder="PLxxxxxxxxxxxxxxxx"
                className="w-full px-3 py-2 font-mono text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
              />
            </div>
          </div>
        </div>

        {/* Standar Upload & Monetisasi */}
        <div className="space-y-4 pt-2 border-t border-white/10">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Standar Upload, Kuota & Transparansi AI
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="shorts-default-privacy" className="block text-xs font-medium text-slate-300">
                Privasi Default Upload
              </label>
              <select
                id="shorts-default-privacy"
                value={form.defaultPrivacyStatus}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    defaultPrivacyStatus: e.target.value as YouTubePrivacyStatus,
                  }))
                }
                className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
              >
                <option value="unlisted">Unlisted (Disarankan)</option>
                <option value="private">Private</option>
                <option value="public">Public (Langsung Tayang)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="shorts-quota-limit" className="block text-xs font-medium text-slate-300">
                Kuota Harian Maksimal (1–6)
              </label>
              <input
                id="shorts-quota-limit"
                type="number"
                min={SHORTS_LIMITS.dailyQuotaMin}
                max={SHORTS_LIMITS.dailyQuotaMax}
                value={form.dailyQuotaLimit}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    dailyQuotaLimit: Math.min(
                      SHORTS_LIMITS.dailyQuotaMax,
                      Math.max(SHORTS_LIMITS.dailyQuotaMin, Number(e.target.value) || 1)
                    ),
                  }))
                }
                className="w-full px-3 py-2 font-mono text-sm bg-[#0B0F17] border border-white/15 rounded text-white tabular-nums focus:outline-none focus:border-sky-400"
              />
              <p className="text-[11px] text-slate-400">
                Batas API gratis YouTube Data v3 (10.000 unit/hari).
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="shorts-max-duration" className="block text-xs font-medium text-slate-300">
                Durasi Maksimal (15–180 dtk)
              </label>
              <input
                id="shorts-max-duration"
                type="number"
                min={SHORTS_LIMITS.maxDurationMinSec}
                max={SHORTS_LIMITS.maxDurationMaxSec}
                value={form.maxDurationSec}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    maxDurationSec: Math.min(
                      SHORTS_LIMITS.maxDurationMaxSec,
                      Math.max(SHORTS_LIMITS.maxDurationMinSec, Number(e.target.value) || 60)
                    ),
                  }))
                }
                className="w-full px-3 py-2 font-mono text-sm bg-[#0B0F17] border border-white/15 rounded text-white tabular-nums focus:outline-none focus:border-sky-400"
              />
            </div>

            <div className="p-3 rounded border border-white/10 bg-[#0B0F17] flex items-start gap-2.5">
              <input
                id="shorts-synthetic-media"
                type="checkbox"
                checked={form.defaultContainsSyntheticMedia}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    defaultContainsSyntheticMedia: e.target.checked,
                  }))
                }
                className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#111827] text-sky-500"
              />
              <label htmlFor="shorts-synthetic-media" className="text-xs text-slate-200 leading-snug cursor-pointer">
                Tandai <span className="font-semibold text-white">Synthetic Media (AI)</span> secara default sesuai kebijakan monetisasi YouTube.
              </label>
            </div>
          </div>
        </div>

        {/* Template Metadata Default */}
        <div className="space-y-4 pt-2 border-t border-white/10">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Template Metadata Default Shorts
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="shorts-default-hashtags" className="block text-xs font-medium text-slate-300">
                Hashtag Default
              </label>
              <input
                id="shorts-default-hashtags"
                type="text"
                maxLength={SHORTS_LIMITS.defaultHashtagsMaxLength}
                value={form.defaultHashtags}
                onChange={(e) => setForm((prev) => ({ ...prev, defaultHashtags: e.target.value }))}
                className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="shorts-default-tags" className="block text-xs font-medium text-slate-300">
                Tags Default (Dipisahkan Koma)
              </label>
              <input
                id="shorts-default-tags"
                type="text"
                maxLength={SHORTS_LIMITS.defaultTagsMaxLength}
                value={form.defaultTags}
                onChange={(e) => setForm((prev) => ({ ...prev, defaultTags: e.target.value }))}
                className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="shorts-desc-footer" className="block text-xs font-medium text-slate-300">
              Footer Deskripsi Resmi
            </label>
            <textarea
              id="shorts-desc-footer"
              rows={3}
              maxLength={SHORTS_LIMITS.descriptionFooterMaxLength}
              value={form.descriptionFooter}
              onChange={(e) => setForm((prev) => ({ ...prev, descriptionFooter: e.target.value }))}
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
            />
          </div>
        </div>

        {/* Koneksi Backend Relayer */}
        <div className="space-y-3 pt-2 border-t border-white/10">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Koneksi Backend Relayer YouTube (Hostinger)
            </h3>
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Bebas Secret di Frontend</span>
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <input
              id="shorts-upload-api-url"
              type="url"
              maxLength={SHORTS_LIMITS.uploadApiUrlMaxLength}
              value={form.uploadApiUrl}
              onChange={(e) => setForm((prev) => ({ ...prev, uploadApiUrl: e.target.value }))}
              placeholder="https://api.samuderakepri.co.id/api/youtube/upload"
              className="flex-1 px-3 py-2 font-mono text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
            />
            <button
              type="button"
              disabled={checkingBackend}
              onClick={handleCheckBackend}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded border border-sky-400/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Activity className={`w-4 h-4 ${checkingBackend ? 'animate-pulse' : ''}`} />
              <span>{checkingBackend ? 'Memeriksa...' : 'Cek Koneksi Backend'}</span>
            </button>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            Kredensial OAuth (<span className="font-mono">YOUTUBE_CLIENT_ID</span>, <span className="font-mono">YOUTUBE_CLIENT_SECRET</span>, <span className="font-mono">YOUTUBE_REFRESH_TOKEN</span>) hanya disimpan di server backend relayer, tidak pernah di kode aplikasi web ini.
          </p>

          {backendResult && (
            <div
              role="status"
              className={`p-3.5 rounded border flex items-start gap-2.5 text-xs leading-relaxed ${
                backendResult.ok
                  ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
                  : 'border-red-500/40 bg-red-950/35 text-red-200'
              }`}
            >
              {backendResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-0.5">
                <p className="font-semibold">
                  {backendResult.ok ? 'Backend Relayer Terhubung' : 'Backend Relayer Belum Siap'}
                </p>
                <p>{backendResult.message}</p>
                {backendResult.statusUrl && (
                  <p className="font-mono text-[10px] opacity-80">{backendResult.statusUrl}</p>
                )}
              </div>
            </div>
          )}
        </div>

        {feedback && (
          <div
            role="status"
            className={`p-3 rounded border text-xs leading-relaxed ${
              feedback.type === 'success'
                ? 'border-emerald-500/35 bg-emerald-950/35 text-emerald-200'
                : 'border-red-500/35 bg-red-950/35 text-red-200'
            }`}
          >
            {feedback.message}
          </div>
        )}

        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Save className="w-4 h-4 shrink-0" />
            <span>{saving ? 'Menyimpan...' : 'Simpan Pengaturan Shorts'}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
