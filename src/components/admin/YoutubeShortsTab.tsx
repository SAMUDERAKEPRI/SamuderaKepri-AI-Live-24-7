import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileVideo,
  Save,
  Settings,
  Smartphone,
  Sparkles,
  UploadCloud,
  XCircle,
  Youtube,
} from 'lucide-react';
import { saveYouTubeUploadRecord } from '../../lib/firebase';
import {
  generateShortsMetadata,
  getTodayWibDateKey,
  inspectShortsVideoFile,
  uploadVideoToShortsBackend,
} from '../../lib/shortsMetadata';
import { BroadcastPlaylist, PlaylistItem } from '../../types/broadcast';
import {
  SHORTS_LIMITS,
  ShortsEditableMetadata,
  ShortsUploadStatus,
  statusFromPrivacy,
  VideoFileInspection,
  YouTubePrivacyStatus,
  YouTubeShortsSettings,
  YouTubeUploadRecord,
} from '../../types/shorts';

interface YoutubeShortsTabProps {
  user: User;
  playlist: BroadcastPlaylist | null;
  shortsSettings: YouTubeShortsSettings;
  uploadsMap: Record<string, YouTubeUploadRecord>;
  onUploadRecordSaved: (record: YouTubeUploadRecord) => void;
  onOpenSettingsTab: () => void;
  onNavigateShorts: () => void;
}

export function toSafeShortsDocId(rawId: string | number): string {
  const cleaned = String(rawId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || 'news_item';
}

export function getShortsBadgeStyle(status: ShortsUploadStatus): string {
  switch (status) {
    case 'Sudah Tayang':
      return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
    case 'Unlisted':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
    case 'Private':
      return 'border-violet-500/40 bg-violet-500/15 text-violet-300';
    case 'Draft':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
    case 'Gagal':
      return 'border-red-500/40 bg-red-500/15 text-red-300';
    default:
      return 'border-white/15 bg-white/5 text-slate-400';
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function YoutubeShortsTab({
  user,
  playlist,
  shortsSettings,
  uploadsMap,
  onUploadRecordSaved,
  onOpenSettingsTab,
  onNavigateShorts,
}: YoutubeShortsTabProps) {
  const items = playlist?.items ?? [];
  const [selectedNewsId, setSelectedNewsId] = useState<string>('');

  useEffect(() => {
    if (!selectedNewsId && items.length > 0) {
      setSelectedNewsId(toSafeShortsDocId(items[0].id));
    }
  }, [items, selectedNewsId]);

  const selectedItem: PlaylistItem | null = useMemo(() => {
    return items.find((it) => toSafeShortsDocId(it.id) === selectedNewsId) ?? items[0] ?? null;
  }, [items, selectedNewsId]);

  const safeDocId = selectedItem ? toSafeShortsDocId(selectedItem.id) : '';
  const existingRecord = safeDocId ? uploadsMap[safeDocId] : undefined;

  const [metadata, setMetadata] = useState<ShortsEditableMetadata>({
    title: '',
    narration: '',
    description: '',
    tags: '',
    hashtags: '',
    playlistName: shortsSettings.playlistName,
  });
  const [privacyStatus, setPrivacyStatus] = useState<YouTubePrivacyStatus>(
    shortsSettings.defaultPrivacyStatus
  );
  const [containsSyntheticMedia, setContainsSyntheticMedia] = useState<boolean>(
    shortsSettings.defaultContainsSyntheticMedia
  );

  const [inspection, setInspection] = useState<VideoFileInspection | null>(null);
  const [inspectionError, setInspectionError] = useState<string>('');
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const [savingDraft, setSavingDraft] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  const revokeActiveObjectUrl = () => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      revokeActiveObjectUrl();
    };
  }, []);

  // Load saved record or generated baseline when switching selected news item
  useEffect(() => {
    if (!selectedItem) return;
    setActionFeedback(null);
    setInspectionError('');
    revokeActiveObjectUrl();
    setInspection(null);

    if (existingRecord) {
      setMetadata({
        title: existingRecord.title || selectedItem.title.slice(0, SHORTS_LIMITS.titleMaxLength),
        narration: existingRecord.narration || selectedItem.script || '',
        description: existingRecord.description || '',
        tags: existingRecord.tags || shortsSettings.defaultTags,
        hashtags: existingRecord.hashtags || shortsSettings.defaultHashtags,
        playlistName: existingRecord.playlistName || shortsSettings.playlistName,
      });
      setPrivacyStatus(existingRecord.privacyStatus || shortsSettings.defaultPrivacyStatus);
      setContainsSyntheticMedia(existingRecord.containsSyntheticMedia);
    } else {
      const generated = generateShortsMetadata(selectedItem, shortsSettings);
      setMetadata(generated);
      setPrivacyStatus(shortsSettings.defaultPrivacyStatus);
      setContainsSyntheticMedia(shortsSettings.defaultContainsSyntheticMedia);
    }
  }, [selectedItem?.id, existingRecord, shortsSettings]);

  const todayWib = getTodayWibDateKey();
  const todayUploadCount = useMemo(() => {
    return Object.values(uploadsMap).filter(
      (rec) => rec.uploadedDayWib === todayWib && Boolean(rec.youtubeVideoId)
    ).length;
  }, [todayWib, uploadsMap]);

  const isQuotaWarning = todayUploadCount >= 3 && todayUploadCount < shortsSettings.dailyQuotaLimit;
  const isQuotaExceeded = todayUploadCount >= shortsSettings.dailyQuotaLimit;
  const isDuplicateUploaded = Boolean(existingRecord?.youtubeVideoId);

  const handleGenerateMetadata = () => {
    if (!selectedItem) return;
    const generated = generateShortsMetadata(selectedItem, shortsSettings);
    setMetadata(generated);
    setActionFeedback({
      type: 'success',
      message: 'Metadata AI terstruktur berhasil dibuat. Silakan tinjau atau sunting sebelum disimpan/dikirim.',
    });
  };

  const handleVideoFile = async (file: File | undefined) => {
    if (!file) return;
    setInspectionError('');
    setActionFeedback(null);

    if (!file.type.includes('mp4') && !file.type.includes('webm')) {
      setInspectionError('Format file harus video MP4 (.mp4) atau WebM (.webm).');
      return;
    }

    try {
      const result = await inspectShortsVideoFile(file, shortsSettings.maxDurationSec);
      revokeActiveObjectUrl();
      activeObjectUrlRef.current = result.objectUrl;
      setInspection(result);
    } catch (err) {
      revokeActiveObjectUrl();
      setInspection(null);
      setInspectionError(
        err instanceof Error ? err.message : 'Gagal membaca metadata video.'
      );
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    void handleVideoFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    void handleVideoFile(file);
  };

  const handleSaveDraft = async () => {
    if (!selectedItem || !safeDocId || isDuplicateUploaded) return;
    setActionFeedback(null);
    setSavingDraft(true);

    const draftRecord: Omit<YouTubeUploadRecord, 'uploadedAt' | 'updatedAt' | 'uploadedBy'> = {
      newsId: safeDocId,
      newsTitle: selectedItem.title,
      title: metadata.title.trim() || selectedItem.title.slice(0, SHORTS_LIMITS.titleMaxLength),
      narration: metadata.narration.trim(),
      description: metadata.description.trim(),
      tags: metadata.tags.trim(),
      hashtags: metadata.hashtags.trim(),
      playlistName: metadata.playlistName.trim() || shortsSettings.playlistName,
      playlistId: shortsSettings.playlistId.trim(),
      sourceUrl: selectedItem.link || '',
      privacyStatus,
      containsSyntheticMedia,
      status: 'Draft',
      aspectRatio: '9:16',
      width: inspection?.width ?? 0,
      height: inspection?.height ?? 0,
      durationSec: inspection?.durationSec ?? 0,
      youtubeVideoId: '',
      youtubeUrl: '',
      errorMessage: '',
      uploadedDayWib: '',
    };

    try {
      await saveYouTubeUploadRecord(draftRecord, user);
      onUploadRecordSaved({
        ...draftRecord,
        uploadedAt: existingRecord?.uploadedAt,
        updatedAt: new Date().toISOString(),
        uploadedBy: user.uid,
      });
      setActionFeedback({
        type: 'success',
        message: `Draft metadata Shorts untuk berita #${safeDocId} berhasil disimpan ke Firestore.`,
      });
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Gagal menyimpan draft Shorts ke Firestore.',
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const canUploadNow =
    Boolean(selectedItem) &&
    shortsSettings.enabled &&
    !isDuplicateUploaded &&
    !isQuotaExceeded &&
    Boolean(inspection?.isValidShorts) &&
    metadata.title.trim().length > 0 &&
    !uploading;

  const handleUploadShorts = async () => {
    if (!selectedItem || !safeDocId || !inspection || !canUploadNow) return;
    setActionFeedback(null);

    if (!shortsSettings.uploadApiUrl.trim()) {
      setActionFeedback({
        type: 'error',
        message: 'URL Backend Relayer belum diisi di tab Pengaturan Shorts.',
      });
      return;
    }

    setUploading(true);
    try {
      const idToken = await user.getIdToken();
      const uploadResponse = await uploadVideoToShortsBackend({
        uploadApiUrl: shortsSettings.uploadApiUrl,
        idToken,
        videoFile: inspection.file,
        newsId: safeDocId,
        title: metadata.title.trim(),
        description: metadata.description.trim(),
        tags: metadata.tags.trim(),
        hashtags: metadata.hashtags.trim(),
        privacyStatus,
        containsSyntheticMedia,
        playlistName: metadata.playlistName.trim() || shortsSettings.playlistName,
        playlistId: shortsSettings.playlistId.trim(),
        sourceUrl: selectedItem.link || '',
        width: inspection.width,
        height: inspection.height,
        durationSec: inspection.durationSec,
      });

      const nextStatus = statusFromPrivacy(privacyStatus);
      const uploadedRecord: Omit<YouTubeUploadRecord, 'uploadedAt' | 'updatedAt' | 'uploadedBy'> = {
        newsId: safeDocId,
        newsTitle: selectedItem.title,
        title: metadata.title.trim(),
        narration: metadata.narration.trim(),
        description: metadata.description.trim(),
        tags: metadata.tags.trim(),
        hashtags: metadata.hashtags.trim(),
        playlistName: metadata.playlistName.trim() || shortsSettings.playlistName,
        playlistId: shortsSettings.playlistId.trim(),
        sourceUrl: selectedItem.link || '',
        privacyStatus,
        containsSyntheticMedia,
        status: nextStatus,
        aspectRatio: '9:16',
        width: inspection.width,
        height: inspection.height,
        durationSec: inspection.durationSec,
        youtubeVideoId: uploadResponse.youtubeVideoId,
        youtubeUrl: uploadResponse.youtubeUrl,
        errorMessage: '',
        uploadedDayWib: todayWib,
      };

      await saveYouTubeUploadRecord(uploadedRecord, user);
      onUploadRecordSaved({
        ...uploadedRecord,
        uploadedAt: existingRecord?.uploadedAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        uploadedBy: user.uid,
      });

      setActionFeedback({
        type: 'success',
        message: `Video Shorts berhasil diunggah ke YouTube (${nextStatus})! ID: ${uploadResponse.youtubeVideoId}`,
      });
    } catch (err) {
      const errorMsg =
        err instanceof Error
          ? err.message
          : 'Gagal mengirim video ke YouTube Shorts.';

      // Record failed attempt only when not previously uploaded
      if (!isDuplicateUploaded) {
        const failedRecord: Omit<
          YouTubeUploadRecord,
          'uploadedAt' | 'updatedAt' | 'uploadedBy'
        > = {
          newsId: safeDocId,
          newsTitle: selectedItem.title,
          title: metadata.title.trim() || selectedItem.title.slice(0, SHORTS_LIMITS.titleMaxLength),
          narration: metadata.narration.trim(),
          description: metadata.description.trim(),
          tags: metadata.tags.trim(),
          hashtags: metadata.hashtags.trim(),
          playlistName: metadata.playlistName.trim() || shortsSettings.playlistName,
          playlistId: shortsSettings.playlistId.trim(),
          sourceUrl: selectedItem.link || '',
          privacyStatus,
          containsSyntheticMedia,
          status: 'Gagal',
          aspectRatio: '9:16',
          width: inspection.width,
          height: inspection.height,
          durationSec: inspection.durationSec,
          youtubeVideoId: '',
          youtubeUrl: '',
          errorMessage: errorMsg.slice(0, 500),
          uploadedDayWib: '',
        };
        try {
          await saveYouTubeUploadRecord(failedRecord, user);
          onUploadRecordSaved({
            ...failedRecord,
            uploadedAt: existingRecord?.uploadedAt,
            updatedAt: new Date().toISOString(),
            uploadedBy: user.uid,
          });
        } catch {
          // Ignore secondary logging failure
        }
      }

      setActionFeedback({
        type: 'error',
        message: errorMsg,
      });
    } finally {
      setUploading(false);
    }
  };

  const wordCount = metadata.narration
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const estNarrationSec = Math.round((wordCount / 2.3) * 10) / 10;

  return (
    <div className="space-y-6">
      {/* Status & Quota Summary Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 border border-white/10 bg-[#111827] rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-white font-display">
                Channel Target: {shortsSettings.channelHandle}
              </span>
              <span
                className={`px-2 py-0.5 text-[11px] font-semibold rounded border ${
                  shortsSettings.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                }`}
              >
                {shortsSettings.enabled ? 'Upload Aktif' : 'Upload Nonaktif'}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Playlist: <span className="text-slate-200">{shortsSettings.playlistName}</span> · Privasi Default: <span className="font-mono text-sky-300">{shortsSettings.defaultPrivacyStatus}</span> · Maks {shortsSettings.maxDurationSec} dtk
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onNavigateShorts}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border border-sky-400/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Buka /shorts (9:16)</span>
            </button>
            <button
              type="button"
              onClick={onOpenSettingsTab}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Pengaturan</span>
            </button>
          </div>
        </div>

        <div
          className={`lg:col-span-5 border rounded-lg p-4 flex items-center justify-between gap-4 ${
            isQuotaExceeded
              ? 'border-red-500/40 bg-red-950/30'
              : isQuotaWarning
              ? 'border-amber-500/40 bg-amber-950/25'
              : 'border-white/10 bg-[#111827]'
          }`}
        >
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Kuota Upload Hari Ini ({todayWib} WIB)
            </p>
            <p className="text-xs text-slate-400">
              {isQuotaExceeded
                ? 'Batas harian tercapai. Upload dikunci untuk melindungi kuota API.'
                : isQuotaWarning
                ? 'Mendekati batas harian YouTube Data API v3.'
                : 'Aman — dalam batas kuota gratis YouTube API.'}
            </p>
          </div>
          <div className="text-right shrink-0">
            <span
              className={`font-mono text-xl font-bold tabular-nums ${
                isQuotaExceeded
                  ? 'text-red-300'
                  : isQuotaWarning
                  ? 'text-amber-300'
                  : 'text-emerald-300'
              }`}
            >
              {todayUploadCount}/{shortsSettings.dailyQuotaLimit}
            </span>
          </div>
        </div>
      </div>

      {!shortsSettings.enabled && (
        <div className="p-4 rounded-lg border border-amber-500/35 bg-amber-950/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-200 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Fitur pengiriman ke YouTube Shorts sedang <strong>Nonaktif</strong> di Pengaturan Shorts. Anda tetap bisa menyusun draft metadata dan menguji file 9:16, lalu aktifkan saklar utama saat siap mengirim.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenSettingsTab}
            className="px-3 py-1.5 text-xs font-semibold rounded bg-amber-400 text-[#0B0F17] hover:bg-amber-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            Aktifkan di Pengaturan Shorts
          </button>
        </div>
      )}

      {/* Main Two-Column Workspace: News Queue (left) + Shorts Prep & Upload (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: News Queue with Dual Status Badges */}
        <div className="lg:col-span-5 border border-white/10 bg-[#111827] rounded-lg overflow-hidden flex flex-col">
          <div className="p-4 border-b border-white/10 flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Daftar Berita untuk Shorts
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Pilih berita untuk validasi video 9:16 & kirim
              </p>
            </div>
            <span className="font-mono text-xs text-sky-400 tabular-nums">
              {items.length} Item
            </span>
          </div>

          {items.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Belum ada berita di antrean /broadcast/playlist.json.
            </div>
          ) : (
            <div className="divide-y divide-white/10 max-h-[780px] overflow-y-auto">
              {items.map((item, idx) => {
                const docId = toSafeShortsDocId(item.id);
                const isSelected = safeDocId === docId;
                const rec = uploadsMap[docId];
                const shortsStatus: ShortsUploadStatus = rec?.status ?? 'Belum Siap';

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedNewsId(docId)}
                    className={`w-full text-left p-4 transition-colors cursor-pointer space-y-2 ${
                      isSelected ? 'bg-sky-500/10 border-l-2 border-sky-400' : 'hover:bg-white/[0.02]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-slate-400 tabular-nums">
                        #{String(idx + 1).padStart(2, '0')} · {item.category}
                      </span>
                      {rec?.youtubeVideoId && (
                        <span className="font-mono text-[10px] text-emerald-300">
                          YT: {rec.youtubeVideoId}
                        </span>
                      )}
                    </div>

                    <p className="text-sm font-semibold text-white leading-snug line-clamp-2">
                      {item.title}
                    </p>

                    {/* Dual Status Badges: TV 16:9 vs Shorts 9:16 */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${
                          item.audioUrl
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                            : 'border-white/15 bg-white/5 text-slate-300'
                        }`}
                      >
                        TV 16:9: {item.audioUrl ? 'Siap Tayang' : 'Web Speech'}
                      </span>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${getShortsBadgeStyle(
                          shortsStatus
                        )}`}
                      >
                        Shorts 9:16: {shortsStatus}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Prep & Upload Panel */}
        <div className="lg:col-span-7 space-y-6">
          {!selectedItem ? (
            <div className="border border-white/10 bg-[#111827] rounded-lg p-8 text-center text-sm text-slate-400">
              Pilih salah satu berita di sebelah kiri untuk menyiapkan YouTube Shorts.
            </div>
          ) : (
            <div className="border border-white/10 bg-[#111827] rounded-lg p-6 space-y-6">
              {/* Selected Item Header */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-white/10 pb-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-sky-400">ID: {safeDocId}</span>
                    <span
                      className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${getShortsBadgeStyle(
                        existingRecord?.status ?? 'Belum Siap'
                      )}`}
                    >
                      Status Shorts: {existingRecord?.status ?? 'Belum Siap'}
                    </span>
                  </div>
                  <h3 className="font-display text-base font-bold text-white leading-snug">
                    {selectedItem.title}
                  </h3>
                  {selectedItem.link && (
                    <a
                      href={selectedItem.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-sky-300 transition-colors"
                    >
                      <span>Buka berita sumber resmi</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleGenerateMetadata}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Generate Metadata AI</span>
                  </button>
                  {!isDuplicateUploaded && (
                    <button
                      type="button"
                      disabled={savingDraft}
                      onClick={handleSaveDraft}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{savingDraft ? 'Menyimpan...' : 'Simpan Draft'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Anti-Duplicate Uploaded Notice */}
              {isDuplicateUploaded && existingRecord && (
                <div className="p-4 rounded-md border border-emerald-500/40 bg-emerald-950/35 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 text-xs text-emerald-200">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-semibold text-white">
                        Berita ini sudah pernah diunggah ke YouTube Shorts ({existingRecord.status})
                      </p>
                      <p className="font-mono text-[11px] text-emerald-300">
                        Video ID: {existingRecord.youtubeVideoId} · {existingRecord.width}x{existingRecord.height} ({existingRecord.aspectRatio})
                      </p>
                    </div>
                  </div>
                  {existingRecord.youtubeUrl && (
                    <a
                      href={existingRecord.youtubeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-emerald-500 text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
                    >
                      <Youtube className="w-3.5 h-3.5" />
                      <span>Lihat di YouTube</span>
                    </a>
                  )}
                </div>
              )}

              {/* Video File Picker & Hard 9:16 Validation */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                    File Video Vertikal 9:16 (MP4 / WebM)
                  </label>
                  <span className="text-[11px] text-slate-400">
                    Wajib tinggi &gt; lebar &amp; maks {shortsSettings.maxDurationSec} dtk
                  </span>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingFile(true);
                  }}
                  onDragLeave={() => setIsDraggingFile(false)}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  className={`p-5 rounded-lg border-2 border-dashed transition-colors cursor-pointer text-center space-y-2 ${
                    isDraggingFile
                      ? 'border-sky-400 bg-sky-500/10'
                      : 'border-white/15 bg-[#0B0F17] hover:border-white/30'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/mp4,video/webm"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <FileVideo className="w-7 h-7 text-sky-400 mx-auto" />
                  <p className="text-xs font-semibold text-white">
                    Klik untuk pilih file video Shorts atau tarik &amp; lepas ke sini
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Sistem akan membaca dimensi asli video dan memblokir otomatis jika format Landscape 16:9 terdeteksi.
                  </p>
                </div>

                {inspectionError && (
                  <div className="p-3 rounded border border-red-500/40 bg-red-950/35 text-xs text-red-200 flex items-start gap-2">
                    <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    <span>{inspectionError}</span>
                  </div>
                )}

                {inspection && (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 p-4 rounded-lg border border-white/10 bg-[#0B0F17]">
                    {/* Preview 9:16 */}
                    <div className="sm:col-span-5 flex justify-center">
                      <div className="w-36 aspect-[9/16] rounded-md overflow-hidden bg-black border border-white/15">
                        <video
                          src={inspection.objectUrl}
                          controls
                          playsInline
                          className="w-full h-full object-contain"
                        />
                      </div>
                    </div>

                    {/* Technical Metadata & Validation */}
                    <div className="sm:col-span-7 space-y-3 flex flex-col justify-between">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-white truncate">
                            {inspection.file.name}
                          </span>
                          <span
                            className={`px-2 py-0.5 text-[11px] font-bold rounded border shrink-0 ${
                              inspection.isValidShorts
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : 'border-red-500/40 bg-red-500/15 text-red-300'
                            }`}
                          >
                            {inspection.isValidShorts ? '✅ Vertikal 9:16' : '❌ Bukan Shorts'}
                          </span>
                        </div>

                        <dl className="grid grid-cols-2 gap-2 text-xs">
                          <div className="p-2 rounded bg-[#111827] border border-white/5">
                            <dt className="text-[10px] text-slate-400">Resolusi</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {inspection.width}x{inspection.height}
                            </dd>
                          </div>
                          <div className="p-2 rounded bg-[#111827] border border-white/5">
                            <dt className="text-[10px] text-slate-400">Rasio</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {inspection.aspectRatioLabel}
                            </dd>
                          </div>
                          <div className="p-2 rounded bg-[#111827] border border-white/5">
                            <dt className="text-[10px] text-slate-400">Durasi</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {inspection.durationSec.toFixed(1)} dtk
                            </dd>
                          </div>
                          <div className="p-2 rounded bg-[#111827] border border-white/5">
                            <dt className="text-[10px] text-slate-400">Ukuran File</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {formatFileSize(inspection.sizeBytes)}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      {inspection.blockingReasons.length > 0 && (
                        <div className="p-3 rounded border border-red-500/50 bg-red-950/50 text-xs text-red-200 space-y-1">
                          {inspection.blockingReasons.map((reason) => (
                            <p key={reason} className="font-medium leading-relaxed">
                              ⛔ {reason}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Editable Metadata Form */}
              <div className="space-y-4 pt-2 border-t border-white/10">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="shorts-title" className="block text-xs font-medium text-slate-300">
                      Judul YouTube Shorts
                    </label>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {metadata.title.length}/{SHORTS_LIMITS.titleMaxLength}
                    </span>
                  </div>
                  <input
                    id="shorts-title"
                    type="text"
                    maxLength={SHORTS_LIMITS.titleMaxLength}
                    value={metadata.title}
                    onChange={(e) => setMetadata((prev) => ({ ...prev, title: e.target.value }))}
                    className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="shorts-narration" className="block text-xs font-medium text-slate-300">
                      Naskah Narasi Ringkas (Target 35–55 detik)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {wordCount} kata (~{estNarrationSec} dtk)
                    </span>
                  </div>
                  <textarea
                    id="shorts-narration"
                    rows={4}
                    maxLength={SHORTS_LIMITS.narrationMaxLength}
                    value={metadata.narration}
                    onChange={(e) => setMetadata((prev) => ({ ...prev, narration: e.target.value }))}
                    className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400 leading-relaxed"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="shorts-description" className="block text-xs font-medium text-slate-300">
                    Deskripsi Video (Ringkasan + Link Resmi + Credit)
                  </label>
                  <textarea
                    id="shorts-description"
                    rows={4}
                    maxLength={SHORTS_LIMITS.descriptionMaxLength}
                    value={metadata.description}
                    onChange={(e) => setMetadata((prev) => ({ ...prev, description: e.target.value }))}
                    className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400 leading-relaxed"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="shorts-tags" className="block text-xs font-medium text-slate-300">
                        Tags YouTube
                      </label>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {metadata.tags.length}/{SHORTS_LIMITS.tagsMaxLength}
                      </span>
                    </div>
                    <input
                      id="shorts-tags"
                      type="text"
                      maxLength={SHORTS_LIMITS.tagsMaxLength}
                      value={metadata.tags}
                      onChange={(e) => setMetadata((prev) => ({ ...prev, tags: e.target.value }))}
                      className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="shorts-hashtags" className="block text-xs font-medium text-slate-300">
                      Hashtags
                    </label>
                    <input
                      id="shorts-hashtags"
                      type="text"
                      maxLength={SHORTS_LIMITS.hashtagsMaxLength}
                      value={metadata.hashtags}
                      onChange={(e) => setMetadata((prev) => ({ ...prev, hashtags: e.target.value }))}
                      className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                  <div className="space-y-1.5">
                    <label htmlFor="shorts-playlist" className="block text-xs font-medium text-slate-300">
                      Playlist Tujuan
                    </label>
                    <input
                      id="shorts-playlist"
                      type="text"
                      maxLength={SHORTS_LIMITS.playlistNameMaxLength}
                      value={metadata.playlistName}
                      onChange={(e) =>
                        setMetadata((prev) => ({ ...prev, playlistName: e.target.value }))
                      }
                      className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="shorts-privacy" className="block text-xs font-medium text-slate-300">
                      Visibilitas Upload
                    </label>
                    <select
                      id="shorts-privacy"
                      value={privacyStatus}
                      onChange={(e) => setPrivacyStatus(e.target.value as YouTubePrivacyStatus)}
                      className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-sky-400"
                    >
                      <option value="unlisted">Unlisted (Aman)</option>
                      <option value="private">Private</option>
                      <option value="public">Public (Tayang)</option>
                    </select>
                  </div>

                  <div className="p-2.5 rounded border border-white/10 bg-[#0B0F17] flex items-center gap-2.5 self-end">
                    <input
                      id="shorts-item-synthetic"
                      type="checkbox"
                      checked={containsSyntheticMedia}
                      onChange={(e) => setContainsSyntheticMedia(e.target.checked)}
                      className="h-4 w-4 rounded border-white/20 bg-[#111827] text-sky-500"
                    />
                    <label htmlFor="shorts-item-synthetic" className="text-xs text-slate-200 cursor-pointer leading-tight">
                      Konten AI / Synthetic Media
                    </label>
                  </div>
                </div>
              </div>

              {actionFeedback && (
                <div
                  role="status"
                  className={`p-3.5 rounded border text-xs leading-relaxed ${
                    actionFeedback.type === 'success'
                      ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
                      : 'border-red-500/40 bg-red-950/35 text-red-200'
                  }`}
                >
                  {actionFeedback.message}
                </div>
              )}

              {/* Submit Upload Button */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-white/10">
                <p className="text-[11px] text-slate-400">
                  {!shortsSettings.enabled
                    ? 'Aktifkan saklar upload di tab Pengaturan Shorts terlebih dahulu.'
                    : isDuplicateUploaded
                    ? 'Upload dinonaktifkan karena berita ini sudah terunggah.'
                    : isQuotaExceeded
                    ? 'Kuota harian upload Shorts sudah penuh.'
                    : !inspection
                    ? 'Pilih file video vertikal 9:16 untuk mengaktifkan tombol kirim.'
                    : !inspection.isValidShorts
                    ? 'Upload diblokir oleh validasi anti-landscape 9:16.'
                    : 'Siap dikirim ke YouTube Shorts melalui backend relayer aman.'}
                </p>

                <button
                  type="button"
                  disabled={!canUploadNow}
                  onClick={handleUploadShorts}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded bg-red-600 text-white hover:bg-red-500 disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <UploadCloud className="w-4 h-4 shrink-0" />
                  <span>{uploading ? 'Mengunggah ke YouTube...' : 'Kirim ke YouTube Shorts'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
