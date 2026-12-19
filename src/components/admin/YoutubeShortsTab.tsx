import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  ExternalLink,
  FileAudio,
  FileVideo,
  Film,
  Image as ImageIcon,
  Layers,
  Mic,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Smartphone,
  Sparkles,
  Square,
  UploadCloud,
  Volume2,
  XCircle,
  Youtube,
} from 'lucide-react';
import {
  incrementYouTubeDailyQuota,
  saveYouTubeUploadRecord,
} from '../../lib/firebase';
import { AutoPublishPipelineState } from '../../hooks/useAutoPublishShorts';
import {
  renderShortsVideo,
  RenderShortsVideoResult,
  ShortsRenderProgress,
} from '../../lib/shortsCompositor';
import {
  formatShortWibDateLabel,
  generateShortsMetadata,
  getTodayWibDateKey,
  inspectShortsVideoFile,
  uploadVideoToShortsBackend,
} from '../../lib/shortsMetadata';
import {
  BroadcastPlaylist,
  PlaylistItem,
  PresenterVoice,
  resolveActivePresenter,
  STUDIO_FALLBACK_BACKDROPS,
} from '../../types/broadcast';
import {
  AutoFilterMode,
  AutoPrivacyStatus,
  SHORTS_LIMITS,
  ShortsEditableMetadata,
  ShortsUploadStatus,
  statusFromPrivacy,
  VideoFileInspection,
  YouTubeDailyQuotaRecord,
  YouTubePrivacyStatus,
  YouTubeShortsSettings,
  YouTubeUploadRecord,
} from '../../types/shorts';

interface YoutubeShortsTabProps {
  user: User;
  playlist: BroadcastPlaylist | null;
  shortsSettings: YouTubeShortsSettings;
  uploadsMap: Record<string, YouTubeUploadRecord>;
  dailyQuota: YouTubeDailyQuotaRecord;
  autoPipeline: AutoPublishPipelineState;
  savingAutoPilot: boolean;
  onUpdateAutoPilot: (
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
  ) => Promise<void>;
  presenterVoice: PresenterVoice;
  presenterName: string;
  studioTickerText?: string;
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
  dailyQuota,
  autoPipeline,
  savingAutoPilot,
  onUpdateAutoPilot,
  presenterVoice,
  presenterName,
  studioTickerText,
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

  const selectedIndex = useMemo(() => {
    const idx = items.findIndex((it) => toSafeShortsDocId(it.id) === selectedNewsId);
    return idx >= 0 ? idx : 0;
  }, [items, selectedNewsId]);

  const selectedItem: PlaylistItem | null = items[selectedIndex] ?? null;

  const activePresenter = useMemo(
    () =>
      resolveActivePresenter(
        selectedItem,
        selectedIndex,
        presenterVoice,
        presenterName
      ),
    [selectedItem, selectedIndex, presenterVoice, presenterName]
  );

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

  // Compositor inputs & state (Theme 9:16 + AudioContext TTS routing)
  const [customVisualFile, setCustomVisualFile] = useState<File | null>(null);
  const [customVisualKind, setCustomVisualKind] = useState<'image' | 'video' | null>(null);
  const [customTtsFile, setCustomTtsFile] = useState<File | null>(null);
  const [bgVideoVolumePct, setBgVideoVolumePct] = useState<number>(20);
  const [monitorAudioDuringRender, setMonitorAudioDuringRender] = useState<boolean>(false);

  const [rendering, setRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState<ShortsRenderProgress>({
    percent: 0,
    stage: '',
    elapsedSec: 0,
    totalSec: 0,
  });
  const [renderError, setRenderError] = useState<string>('');
  const [renderedInspection, setRenderedInspection] = useState<VideoFileInspection | null>(null);
  const [renderedMeta, setRenderedMeta] = useState<RenderShortsVideoResult | null>(null);

  // Explicit bypass option ("Unggah video jadi tanpa template")
  const [allowBypassRender, setAllowBypassRender] = useState<boolean>(false);
  const [bypassInspection, setBypassInspection] = useState<VideoFileInspection | null>(null);
  const [bypassError, setBypassError] = useState<string>('');
  const [isDraggingBypassFile, setIsDraggingBypassFile] = useState(false);

  const [savingDraft, setSavingDraft] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const customVisualInputRef = useRef<HTMLInputElement | null>(null);
  const customAudioInputRef = useRef<HTMLInputElement | null>(null);
  const bypassFileInputRef = useRef<HTMLInputElement | null>(null);

  const renderedObjectUrlRef = useRef<string | null>(null);
  const bypassObjectUrlRef = useRef<string | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const lastSelectedIdRef = useRef<number | null>(null);

  const revokeRenderedUrl = () => {
    if (renderedObjectUrlRef.current) {
      URL.revokeObjectURL(renderedObjectUrlRef.current);
      renderedObjectUrlRef.current = null;
    }
  };

  const revokeBypassUrl = () => {
    if (bypassObjectUrlRef.current) {
      URL.revokeObjectURL(bypassObjectUrlRef.current);
      bypassObjectUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      renderAbortRef.current?.abort();
      revokeRenderedUrl();
      revokeBypassUrl();
    };
  }, []);

  // Reset per-item render & inspection state only when switching to a different news item
  useEffect(() => {
    if (!selectedItem) return;
    if (lastSelectedIdRef.current === selectedItem.id) return;
    lastSelectedIdRef.current = selectedItem.id;

    renderAbortRef.current?.abort();
    setRendering(false);
    setRenderProgress({ percent: 0, stage: '', elapsedSec: 0, totalSec: 0 });
    setRenderError('');
    setActionFeedback(null);
    setBypassError('');

    setCustomVisualFile(null);
    setCustomVisualKind(null);
    setCustomTtsFile(null);

    revokeRenderedUrl();
    setRenderedInspection(null);
    setRenderedMeta(null);

    revokeBypassUrl();
    setBypassInspection(null);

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
  }, [selectedItem, existingRecord, shortsSettings]);

  const todayWib = getTodayWibDateKey();
  const mapTodayCount = useMemo(() => {
    return Object.values(uploadsMap).filter(
      (rec) => rec.uploadedDayWib === todayWib && Boolean(rec.youtubeVideoId)
    ).length;
  }, [todayWib, uploadsMap]);

  const todayUploadCount = Math.max(dailyQuota.count, mapTodayCount);
  const isQuotaWarning = todayUploadCount >= 3 && todayUploadCount < shortsSettings.dailyQuotaLimit;
  const isQuotaExceeded = todayUploadCount >= shortsSettings.dailyQuotaLimit;
  const isDuplicateUploaded = Boolean(existingRecord?.youtubeVideoId);
  const isItemAutoProcessing =
    autoPipeline.isProcessing && autoPipeline.currentNewsId === safeDocId;

  const handleGenerateMetadata = () => {
    if (!selectedItem) return;
    const generated = generateShortsMetadata(selectedItem, shortsSettings);
    setMetadata(generated);
    setActionFeedback({
      type: 'success',
      message:
        'Metadata AI terstruktur berhasil dibuat. Silakan tinjau atau render ulang video Shorts jika perlu.',
    });
  };

  const handleCustomVisualChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setRenderError('');
    if (file.type.startsWith('video/')) {
      setCustomVisualFile(file);
      setCustomVisualKind('video');
    } else if (file.type.startsWith('image/')) {
      setCustomVisualFile(file);
      setCustomVisualKind('image');
    } else {
      setRenderError('Pilih file gambar (.jpg/.png/.webp) atau video (.mp4/.webm) untuk latar.');
    }
  };

  const handleCustomTtsChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setRenderError('');
    if (!file.type.startsWith('audio/')) {
      setRenderError('Pilih file audio narasi yang valid (.mp3, .wav, .m4a, atau .ogg).');
      return;
    }
    setCustomTtsFile(file);
  };

  const handleStartRender = async () => {
    if (!selectedItem || rendering) return;

    setRenderError('');
    setActionFeedback(null);
    revokeRenderedUrl();
    setRenderedInspection(null);
    setRenderedMeta(null);

    const controller = new AbortController();
    renderAbortRef.current = controller;
    setRendering(true);
    setRenderProgress({
      percent: 2,
      stage: 'Menyiapkan mesin kompositor 1080×1920...',
      elapsedSec: 0,
      totalSec: 0,
    });

    try {
      const result = await renderShortsVideo({
        newsId: safeDocId,
        title: metadata.title.trim() || selectedItem.title,
        category: selectedItem.category || 'Kepulauan Riau',
        publishedAt: selectedItem.publishedAt || '',
        narrationText: metadata.narration.trim() || selectedItem.script || selectedItem.title,
        tickerText: studioTickerText?.trim() || undefined,
        presenterName: activePresenter.displayName,
        presenterRole: activePresenter.role,
        presenterPortraitUrl: activePresenter.portraitUrl,
        fallbackPortraitUrl: activePresenter.fallbackPortraitUrl,
        backgroundImageUrl: selectedItem.imageUrl,
        localBackgroundImageUrl: selectedItem.localImageUrl,
        fallbackBackdropUrl: STUDIO_FALLBACK_BACKDROPS[selectedIndex % STUDIO_FALLBACK_BACKDROPS.length],
        backgroundVideoFile: customVisualKind === 'video' ? customVisualFile : null,
        backgroundImageFile: customVisualKind === 'image' ? customVisualFile : null,
        ttsAudioUrl: selectedItem.audioUrl,
        customTtsAudioFile: customTtsFile,
        bgVideoAudioVolume: bgVideoVolumePct / 100,
        maxDurationSec: shortsSettings.maxDurationSec,
        channelHandle: shortsSettings.channelHandle,
        monitorAudio: monitorAudioDuringRender,
        signal: controller.signal,
        onProgress: (prog) => setRenderProgress(prog),
      });

      const inspected = await inspectShortsVideoFile(
        result.file,
        shortsSettings.maxDurationSec,
        result.durationSec
      );
      revokeRenderedUrl();
      renderedObjectUrlRef.current = inspected.objectUrl;
      setRenderedInspection(inspected);
      setRenderedMeta(result);

      setActionFeedback({
        type: 'success',
        message: `Render selesai! Video 9:16 (${inspected.width}×${inspected.height}, ${inspected.durationSec.toFixed(1)} dtk) sudah menyatukan tema Samudera Kepri & suara narasi AI. Silakan cek pratinjau di bawah sebelum mengirim.`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setRenderError('Proses render video Shorts dibatalkan.');
      } else {
        setRenderError(
          err instanceof Error
            ? err.message
            : 'Gagal merender video Shorts 9:16. Periksa audio narasi atau aset latar.'
        );
      }
    } finally {
      renderAbortRef.current = null;
      setRendering(false);
    }
  };

  const handleCancelRender = () => {
    renderAbortRef.current?.abort();
  };

  const handleBypassVideoFile = async (file: File | undefined) => {
    if (!file) return;
    setBypassError('');
    setActionFeedback(null);

    if (!file.type.includes('mp4') && !file.type.includes('webm')) {
      setBypassError('Format file harus video MP4 (.mp4) atau WebM (.webm).');
      return;
    }

    try {
      const result = await inspectShortsVideoFile(file, shortsSettings.maxDurationSec);
      revokeBypassUrl();
      bypassObjectUrlRef.current = result.objectUrl;
      setBypassInspection(result);
    } catch (err) {
      revokeBypassUrl();
      setBypassInspection(null);
      setBypassError(
        err instanceof Error ? err.message : 'Gagal membaca metadata video.'
      );
    }
  };

  const handleBypassFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    void handleBypassVideoFile(file);
    e.target.value = '';
  };

  const handleBypassDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingBypassFile(false);
    const file = e.dataTransfer.files?.[0];
    void handleBypassVideoFile(file);
  };

  // Active upload inspection strictly prefers the final composited render unless bypass is explicitly checked
  const activeUploadInspection = allowBypassRender ? bypassInspection : renderedInspection;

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
      width: activeUploadInspection?.width ?? 0,
      height: activeUploadInspection?.height ?? 0,
      durationSec: activeUploadInspection?.durationSec ?? 0,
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
    !isItemAutoProcessing &&
    !rendering &&
    Boolean(activeUploadInspection?.isValidShorts) &&
    metadata.title.trim().length > 0 &&
    !uploading;

  const handleUploadShorts = async () => {
    if (!selectedItem || !safeDocId || !activeUploadInspection || !canUploadNow) return;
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
        videoFile: activeUploadInspection.file,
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
        width: activeUploadInspection.width,
        height: activeUploadInspection.height,
        durationSec: activeUploadInspection.durationSec,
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
        width: activeUploadInspection.width,
        height: activeUploadInspection.height,
        durationSec: activeUploadInspection.durationSec,
        youtubeVideoId: uploadResponse.youtubeVideoId,
        youtubeUrl: uploadResponse.youtubeUrl,
        errorMessage: '',
        uploadedDayWib: todayWib,
      };

      await saveYouTubeUploadRecord(uploadedRecord, user);
      await incrementYouTubeDailyQuota(
        {
          dateWib: todayWib,
          isAuto: false,
          youtubeVideoId: uploadResponse.youtubeVideoId,
          newsId: safeDocId,
        },
        user
      );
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
          width: activeUploadInspection.width,
          height: activeUploadInspection.height,
          durationSec: activeUploadInspection.durationSec,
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
  const hasTtsReady = Boolean(customTtsFile || selectedItem?.audioUrl);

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
            <p className="font-mono text-[11px] text-slate-400">
              Auto-Pilot: {dailyQuota.autoCount} · Manual: {dailyQuota.manualCount} · Cap Auto: {shortsSettings.maxAutoPerDay}/hari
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

      {/* Auto-Pilot Control Panel + Real-Time Activity Log Monitor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Otomatisasi YouTube Shorts (Auto-Pilot) */}
        <div
          className={`lg:col-span-6 border rounded-lg p-5 space-y-4 transition-colors ${
            shortsSettings.autoPublishEnabled
              ? 'border-emerald-500/45 bg-emerald-950/20'
              : 'border-white/10 bg-[#111827]'
          }`}
        >
          <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-3.5">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Bot
                  className={`w-4 h-4 shrink-0 ${
                    shortsSettings.autoPublishEnabled ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <h2 className="font-display text-sm font-bold text-white">
                  Otomatisasi YouTube Shorts (Auto-Pilot)
                </h2>
                <span
                  className={`px-2 py-0.5 text-[10px] font-bold rounded border uppercase tracking-wider ${
                    shortsSettings.autoPublishEnabled
                      ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-300'
                      : 'border-rose-500/35 bg-rose-500/10 text-rose-300'
                  }`}
                >
                  {shortsSettings.autoPublishEnabled ? 'AKTIF • ON' : 'NONAKTIF • OFF'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Otomatis render video 9:16 (tema + audio edge-tts) dan kirim ke {shortsSettings.channelHandle} setiap ada berita baru dari sinkronisasi GitHub.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={shortsSettings.autoPublishEnabled}
              aria-label="Sakelar Otomatisasi YouTube Shorts (Auto-Pilot)"
              disabled={savingAutoPilot}
              onClick={() =>
                void onUpdateAutoPilot({
                  autoPublishEnabled: !shortsSettings.autoPublishEnabled,
                })
              }
              className={`relative inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
                shortsSettings.autoPublishEnabled
                  ? 'border-emerald-400 bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  : 'border-rose-500/40 bg-rose-950/50 text-rose-200 hover:bg-rose-900/60'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              <span>{shortsSettings.autoPublishEnabled ? 'ON' : 'OFF'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="autopilot-privacy"
                className="block text-[11px] font-medium text-slate-300"
              >
                Privasi Otomatis (Auto-Publish)
              </label>
              <select
                id="autopilot-privacy"
                disabled={savingAutoPilot}
                value={shortsSettings.autoPrivacyStatus}
                onChange={(e) =>
                  void onUpdateAutoPilot({
                    autoPrivacyStatus: e.target.value as AutoPrivacyStatus,
                  })
                }
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-emerald-400"
              >
                <option value="unlisted">Unlisted (Aman / Tinjau Dulu)</option>
                <option value="public">Public (Langsung Tayang)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="autopilot-max-day"
                className="block text-[11px] font-medium text-slate-300"
              >
                Batas Maksimal Auto-Publish / Hari
              </label>
              <select
                id="autopilot-max-day"
                disabled={savingAutoPilot}
                value={shortsSettings.maxAutoPerDay}
                onChange={(e) =>
                  void onUpdateAutoPilot({
                    maxAutoPerDay: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-emerald-400 font-mono"
              >
                {[1, 2, 3, 4, 5, 6].map((val) => (
                  <option key={val} value={val}>
                    {val} video / hari (Aman Kuota API)
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Filter Berita Terbaru (Anti-Duplikat Postingan Lama) */}
          <div className="pt-3 border-t border-white/10 space-y-3">
            <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                disabled={savingAutoPilot}
                checked={shortsSettings.autoOnlyLatestDate}
                onChange={(e) =>
                  void onUpdateAutoPilot({
                    autoOnlyLatestDate: e.target.checked,
                  })
                }
                className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#0B0F17] text-emerald-500"
              />
              <span className="leading-snug">
                <strong className="text-white">Hanya proses berita terbaru (Anti-Duplikat)</strong>
                <span className="block text-[11px] text-slate-400">
                  Jika tidak ada berita terbaru sesuai pengaturan tanggal di bawah, tidak ada video yang dibuat atau diposting ke YouTube Shorts.
                </span>
              </span>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="autopilot-filter-mode"
                  className="block text-[11px] font-medium text-slate-300"
                >
                  Aturan Tanggal Terbaru
                </label>
                <select
                  id="autopilot-filter-mode"
                  disabled={savingAutoPilot || !shortsSettings.autoOnlyLatestDate}
                  value={shortsSettings.autoFilterMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as AutoFilterMode;
                    void onUpdateAutoPilot({
                      autoFilterMode: nextMode,
                      autoMinPublishedDate:
                        nextMode === 'after_date' && !shortsSettings.autoMinPublishedDate
                          ? todayWib
                          : shortsSettings.autoMinPublishedDate,
                    });
                  }}
                  className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-white/15 rounded text-white disabled:opacity-50 focus:outline-none focus:border-emerald-400"
                >
                  <option value="today_wib">Hanya Berita Hari Ini (WIB)</option>
                  <option value="after_date">Sejak Tanggal Mulai (Cutoff WIB)</option>
                  <option value="newest_only">Hanya 1 Berita Paling Baru</option>
                </select>
              </div>

              {shortsSettings.autoOnlyLatestDate &&
              shortsSettings.autoFilterMode === 'after_date' ? (
                <div className="space-y-1">
                  <label
                    htmlFor="autopilot-min-date"
                    className="block text-[11px] font-medium text-slate-300"
                  >
                    Tanggal Mulai Proses (WIB)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="autopilot-min-date"
                      type="date"
                      disabled={savingAutoPilot}
                      value={shortsSettings.autoMinPublishedDate || todayWib}
                      onChange={(e) =>
                        void onUpdateAutoPilot({
                          autoMinPublishedDate: e.target.value,
                        })
                      }
                      className="flex-1 min-w-0 px-2.5 py-1.5 font-mono text-xs bg-[#0B0F17] border border-white/15 rounded text-white focus:outline-none focus:border-emerald-400"
                    />
                    <button
                      type="button"
                      disabled={savingAutoPilot}
                      onClick={() =>
                        void onUpdateAutoPilot({
                          autoMinPublishedDate: todayWib,
                        })
                      }
                      className="px-2.5 py-1.5 text-[11px] font-semibold rounded border border-sky-400/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      Hari Ini
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center px-3 py-2 rounded border border-white/10 bg-[#0B0F17] text-[11px] text-slate-300">
                  <span>
                    {autoPipeline.eligibilitySummary.activeRuleLabel}
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
              <span
                className={`px-2 py-0.5 rounded border ${
                  autoPipeline.eligibilitySummary.eligibleItems.length > 0
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/15 bg-white/5 text-slate-300'
                }`}
              >
                Siap Auto: {autoPipeline.eligibilitySummary.eligibleItems.length}
              </span>
              <span className="px-2 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-300">
                Dilewati (Lama): {autoPipeline.eligibilitySummary.skippedOldItems.length}
              </span>
              <span className="px-2 py-0.5 rounded border border-sky-500/35 bg-sky-500/10 text-sky-300">
                Sudah Tayang: {autoPipeline.eligibilitySummary.skippedUploadedItems.length}
              </span>
              {autoPipeline.eligibilitySummary.latestDateInFeed && (
                <span className="px-2 py-0.5 rounded border border-white/10 bg-[#0B0F17] text-slate-400">
                  Terbaru di Feed: {formatShortWibDateLabel(autoPipeline.eligibilitySummary.latestDateInFeed)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1">
            <span>
              Tersimpan real-time ke <span className="font-mono text-slate-300">settings/youtube_shorts</span>
            </span>
            {savingAutoPilot && (
              <span className="font-mono text-amber-300">Menyimpan ke Firestore...</span>
            )}
          </div>
        </div>

        {/* Right: Log Aktivitas Auto-Publish */}
        <div className="lg:col-span-6 border border-white/10 bg-[#111827] rounded-lg p-5 flex flex-col justify-between space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    autoPipeline.isProcessing
                      ? 'bg-amber-400 animate-ping'
                      : shortsSettings.autoPublishEnabled
                      ? 'bg-emerald-400'
                      : 'bg-slate-500'
                  }`}
                />
                <h2 className="font-display text-sm font-bold text-white truncate">
                  Log Aktivitas Auto-Publish
                </h2>
              </div>
              <p className="text-[11px] text-sky-300 truncate">{autoPipeline.statusLabel}</p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={autoPipeline.isProcessing}
                onClick={() => void autoPipeline.syncAndRunNow()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold rounded border border-sky-400/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3 h-3 ${autoPipeline.isProcessing ? 'animate-spin' : ''}`}
                />
                <span>Cek Berita Baru &amp; Jalankan</span>
              </button>
              <button
                type="button"
                disabled={autoPipeline.isProcessing}
                onClick={() => void autoPipeline.retryFailedAndRun()}
                title="Reset item gagal pada sesi ini dan jalankan ulang antrean"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Gagal</span>
              </button>
            </div>
          </div>

          {autoPipeline.isProcessing && autoPipeline.renderProgress && (
            <div className="p-2.5 rounded border border-amber-500/35 bg-[#0B0F17] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-200 truncate">
                  {autoPipeline.currentNewsId ? `[#${autoPipeline.currentNewsId}] ` : ''}
                  {autoPipeline.renderProgress.stage || 'Merender...'}
                </span>
                <span className="font-mono font-bold text-amber-300 tabular-nums shrink-0">
                  {autoPipeline.renderProgress.percent}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#F59E0B] to-emerald-400 transition-[width] duration-150"
                  style={{ width: `${autoPipeline.renderProgress.percent}%` }}
                />
              </div>
            </div>
          )}

          <div className="h-32 overflow-y-auto rounded border border-white/10 bg-[#0B0F17] p-2.5 space-y-1.5">
            {autoPipeline.logs.map((entry) => (
              <div
                key={entry.id}
                className={`text-[11px] px-2.5 py-1.5 rounded border flex items-start justify-between gap-2 ${
                  entry.level === 'success'
                    ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-200'
                    : entry.level === 'error'
                    ? 'border-red-500/30 bg-red-950/25 text-red-200'
                    : entry.level === 'warning'
                    ? 'border-amber-500/30 bg-amber-950/20 text-amber-200'
                    : entry.level === 'processing'
                    ? 'border-sky-500/30 bg-sky-950/20 text-sky-200'
                    : 'border-white/5 bg-white/[0.02] text-slate-300'
                }`}
              >
                <div className="min-w-0 leading-snug">
                  <span className="font-mono text-[10px] text-slate-400 mr-1.5">
                    [{entry.timestampLabel}]
                  </span>
                  <span>{entry.message}</span>
                </div>
                {entry.youtubeUrl && (
                  <a
                    href={entry.youtubeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-300 hover:underline shrink-0"
                  >
                    <span>Lihat</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
            <span>Sinkronisasi GitHub otomatis setiap 3 menit</span>
            <span>Terakhir cek: {autoPipeline.lastSyncAt || '-'} WIB</span>
          </div>
        </div>
      </div>

      {!shortsSettings.enabled && (
        <div className="p-4 rounded-lg border border-amber-500/35 bg-amber-950/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-200 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Upload <strong>manual</strong> ke YouTube Shorts sedang Nonaktif di Pengaturan Shorts. Anda tetap dapat merender video Shorts 9:16, atau mengaktifkan <strong>Auto-Pilot ON</strong> di atas agar berita baru otomatis diproses.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenSettingsTab}
            className="px-3 py-1.5 text-xs font-semibold rounded bg-amber-400 text-[#0B0F17] hover:bg-amber-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            Buka Pengaturan Shorts
          </button>
        </div>
      )}

      {/* Main Two-Column Workspace: News Queue (left) + Render & Upload Studio (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: News Queue with Dual Status Badges */}
        <div className="lg:col-span-5 border border-white/10 bg-[#111827] rounded-lg overflow-hidden flex flex-col">
          <div className="p-4 border-b border-white/10 flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Daftar Berita untuk Shorts
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Pilih berita untuk render tema + suara 9:16 & kirim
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
            <div className="divide-y divide-white/10 max-h-[860px] overflow-y-auto">
              {items.map((item, idx) => {
                const docId = toSafeShortsDocId(item.id);
                const isSelected = safeDocId === docId;
                const rec = uploadsMap[docId];
                const shortsStatus: ShortsUploadStatus = rec?.status ?? 'Belum Siap';
                const eligibility = autoPipeline.eligibilitySummary.byDocId[docId];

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
                        {eligibility?.publishedDayWib
                          ? ` · ${formatShortWibDateLabel(eligibility.publishedDayWib)}`
                          : ''}
                      </span>
                      {rec?.youtubeVideoId && (
                        <span className="font-mono text-[10px] text-emerald-300 shrink-0">
                          YT: {rec.youtubeVideoId}
                        </span>
                      )}
                    </div>

                    <p className="text-sm font-semibold text-white leading-snug line-clamp-2">
                      {item.title}
                    </p>

                    {/* Dual Status Badges: TV 16:9 vs Shorts 9:16 + Auto-Pilot Freshness */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${
                          item.audioUrl
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                            : 'border-white/15 bg-white/5 text-slate-300'
                        }`}
                      >
                        TV 16:9: {item.audioUrl ? 'MP3 Siap' : 'Web Speech'}
                      </span>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${getShortsBadgeStyle(
                          shortsStatus
                        )}`}
                      >
                        Shorts 9:16: {shortsStatus}
                      </span>
                      {eligibility?.reason === 'eligible' && (
                        <span className="px-2 py-0.5 text-[10px] font-semibold rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                          Auto: Siap Baru
                        </span>
                      )}
                      {(eligibility?.reason === 'not_today_wib' ||
                        eligibility?.reason === 'older_than_cutoff' ||
                        eligibility?.reason === 'not_newest_item') && (
                        <span className="px-2 py-0.5 text-[10px] font-medium rounded border border-white/10 bg-white/5 text-slate-400">
                          Auto: Lama • Dilewati
                        </span>
                      )}
                      {eligibility?.reason === 'duplicate_source_url' && (
                        <span className="px-2 py-0.5 text-[10px] font-medium rounded border border-sky-500/35 bg-sky-500/10 text-sky-300">
                          Auto: URL Sudah Tayang
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Compositor Render Studio & Upload Panel */}
        <div className="lg:col-span-7 space-y-6">
          {!selectedItem ? (
            <div className="border border-white/10 bg-[#111827] rounded-lg p-8 text-center text-sm text-slate-400">
              Pilih salah satu berita di sebelah kiri untuk merender &amp; menyiapkan YouTube Shorts.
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
                        Video ID: {existingRecord.youtubeVideoId} · {existingRecord.width}×{existingRecord.height} ({existingRecord.aspectRatio})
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

              {/* STEP 1: COMPOSITOR STUDIO (1080x1920 Theme + AudioContext TTS Mix) */}
              <div className="rounded-lg border border-sky-500/30 bg-[#0B0F17] p-5 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-amber-400 shrink-0" />
                      <h4 className="font-display text-sm font-bold text-white">
                        Kompositor Video Shorts 9:16 (1080×1920 · 30 fps)
                      </h4>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Menyatukan bingkai Samudera Kepri TV, judul berita, running text, visualizer suara &amp; audio narasi TTS lewat <span className="font-mono text-slate-300">AudioContext</span>.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <img
                      src={activePresenter.portraitUrl}
                      alt={activePresenter.displayName}
                      className="w-8 h-8 rounded object-cover border border-amber-500/40"
                    />
                    <div className="text-[11px] leading-tight">
                      <p className="font-semibold text-white">{activePresenter.displayName}</p>
                      <p className="text-amber-400">Presenter AI</p>
                    </div>
                  </div>
                </div>

                {/* Source Inputs Grid (Visual Background + TTS Audio) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Visual Background Source */}
                  <div className="p-3.5 rounded-md border border-white/10 bg-[#111827] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                        <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                        <span>Latar Visual (Ken Burns / Video)</span>
                      </span>
                      {customVisualFile && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomVisualFile(null);
                            setCustomVisualKind(null);
                          }}
                          className="text-[10px] text-rose-300 hover:text-rose-200 cursor-pointer"
                        >
                          Reset ke Foto Berita
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5">
                      {!customVisualFile && (selectedItem.localImageUrl || selectedItem.imageUrl) && (
                        <img
                          src={selectedItem.localImageUrl || selectedItem.imageUrl}
                          alt={selectedItem.title}
                          referrerPolicy="no-referrer"
                          className="w-14 h-10 rounded object-cover border border-white/15 shrink-0 bg-slate-900"
                        />
                      )}
                      <p className="text-[11px] text-slate-300 leading-relaxed truncate">
                        {customVisualFile
                          ? `File kustom (${customVisualKind === 'video' ? 'Video' : 'Foto'}): ${customVisualFile.name}`
                          : selectedItem.localImageUrl || selectedItem.imageUrl
                          ? `Otomatis: Foto berita (${selectedItem.category})`
                          : `Studio cadangan (${selectedItem.category})`}
                      </p>
                    </div>

                    <input
                      ref={customVisualInputRef}
                      type="file"
                      accept="image/*,video/mp4,video/webm"
                      onChange={handleCustomVisualChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={rendering}
                      onClick={() => customVisualInputRef.current?.click()}
                      className="w-full px-3 py-1.5 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      Unggah Foto / Video Latar Opsional
                    </button>

                    {customVisualKind === 'video' && (
                      <div className="pt-1.5 border-t border-white/10 space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-300">Volume Suara Video Asli</span>
                          <span className="font-mono text-amber-300 tabular-nums">
                            {bgVideoVolumePct}% (TTS 100%)
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={50}
                          step={5}
                          value={bgVideoVolumePct}
                          onChange={(e) => setBgVideoVolumePct(Number(e.target.value))}
                          className="w-full accent-amber-400 cursor-pointer"
                        />
                      </div>
                    )}
                  </div>

                  {/* Audio Narration Source */}
                  <div className="p-3.5 rounded-md border border-white/10 bg-[#111827] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                        <Mic className="w-3.5 h-3.5 text-amber-400" />
                        <span>Audio Narasi AI (TTS)</span>
                      </span>
                      {customTtsFile && (
                        <button
                          type="button"
                          onClick={() => setCustomTtsFile(null)}
                          className="text-[10px] text-rose-300 hover:text-rose-200 cursor-pointer"
                        >
                          Pakai MP3 Segmen
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[11px]">
                      <FileAudio className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="text-slate-200 truncate">
                        {customTtsFile
                          ? `Audio TTS kustom: ${customTtsFile.name}`
                          : selectedItem.audioUrl
                          ? `MP3 edge-tts siap (${selectedItem.audioUrl})`
                          : 'Belum ada MP3 otomatis — unggah file audio narasi'}
                      </span>
                    </div>

                    <input
                      ref={customAudioInputRef}
                      type="file"
                      accept="audio/*"
                      onChange={handleCustomTtsChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={rendering}
                      onClick={() => customAudioInputRef.current?.click()}
                      className="w-full px-3 py-1.5 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      Ganti dengan File Audio TTS (.mp3/.wav)
                    </button>

                    <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        checked={monitorAudioDuringRender}
                        onChange={(e) => setMonitorAudioDuringRender(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-white/20 bg-[#0B0F17] text-amber-400"
                      />
                      <Volume2 className="w-3 h-3 text-slate-400" />
                      <span>Dengarkan suara narasi di speaker saat render</span>
                    </label>
                  </div>
                </div>

                {/* Render Button + Progress Percentage */}
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <button
                      type="button"
                      disabled={
                        rendering ||
                        isItemAutoProcessing ||
                        (!hasTtsReady && customVisualKind !== 'video')
                      }
                      onClick={handleStartRender}
                      className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Film className={`w-4 h-4 shrink-0 ${rendering ? 'animate-spin' : ''}`} />
                      <span>
                        {rendering
                          ? `Merender Tema + Suara (${renderProgress.percent}%)...`
                          : renderedInspection
                          ? 'Render Ulang Video Shorts (Tema + Suara)'
                          : 'Render Video Shorts (Tema + Suara)'}
                      </span>
                    </button>

                    {rendering && (
                      <button
                        type="button"
                        onClick={handleCancelRender}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded border border-rose-500/40 bg-rose-950/50 text-rose-200 hover:bg-rose-900/60 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                        <span>Batalkan</span>
                      </button>
                    )}
                  </div>

                  {(rendering || renderProgress.percent > 0) && (
                    <div className="p-3 rounded border border-white/10 bg-[#111827] space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-200 font-medium truncate">
                          {renderProgress.stage || 'Memproses...'}
                        </span>
                        <span className="font-mono font-bold text-amber-400 tabular-nums shrink-0">
                          {renderProgress.percent}%
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#F59E0B] to-sky-400 transition-[width] duration-150 ease-linear"
                          style={{ width: `${renderProgress.percent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {renderError && (
                    <div className="p-3 rounded border border-red-500/40 bg-red-950/35 text-xs text-red-200 flex items-start gap-2">
                      <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                      <span>{renderError}</span>
                    </div>
                  )}
                </div>

                {/* Rendered Final Video Preview Player (9:16) */}
                {renderedInspection && (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 p-4 rounded-lg border border-emerald-500/40 bg-emerald-950/15">
                    <div className="sm:col-span-5 flex justify-center">
                      <div className="w-44 aspect-[9/16] rounded-md overflow-hidden bg-black border border-emerald-400/40 shadow-lg">
                        <video
                          key={renderedInspection.objectUrl}
                          src={renderedInspection.objectUrl}
                          controls
                          playsInline
                          className="w-full h-full object-contain"
                        />
                      </div>
                    </div>

                    <div className="sm:col-span-7 space-y-3 flex flex-col justify-between">
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-bold text-white">
                            Pratinjau Video Final Shorts
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-2 py-0.5 text-[11px] font-bold rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                              ✅ Tema + Suara Menyatu
                            </span>
                            {renderedMeta && (
                              <span
                                className={`px-2 py-0.5 text-[11px] font-semibold rounded border ${
                                  renderedMeta.usedVisualSource === 'news_photo'
                                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                                    : renderedMeta.usedVisualSource === 'studio_fallback'
                                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                                    : 'border-violet-500/40 bg-violet-500/15 text-violet-300'
                                }`}
                              >
                                {renderedMeta.usedVisualSource === 'news_photo'
                                  ? '📷 Foto Berita Asli'
                                  : renderedMeta.usedVisualSource === 'studio_fallback'
                                  ? '🖼️ Studio Cadangan'
                                  : '🎬 Visual Kustom'}
                              </span>
                            )}
                          </div>
                        </div>

                        <p className="text-[11px] text-slate-300 leading-relaxed">
                          Putar video di samping untuk memastikan bingkai Samudera Kepri TV, judul, running text, dan suara narasi AI terdengar jelas sebelum menekan tombol kirim.
                        </p>

                        <dl className="grid grid-cols-2 gap-2 text-xs">
                          <div className="p-2 rounded bg-[#111827] border border-white/10">
                            <dt className="text-[10px] text-slate-400">Resolusi</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {renderedInspection.width}×{renderedInspection.height}
                            </dd>
                          </div>
                          <div className="p-2 rounded bg-[#111827] border border-white/10">
                            <dt className="text-[10px] text-slate-400">Rasio &amp; Codec</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {renderedInspection.aspectRatioLabel} · {renderedMeta?.mimeType.includes('mp4') ? 'MP4' : 'WebM'}
                            </dd>
                          </div>
                          <div className="p-2 rounded bg-[#111827] border border-white/10">
                            <dt className="text-[10px] text-slate-400">Durasi</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {renderedInspection.durationSec.toFixed(1)} dtk
                            </dd>
                          </div>
                          <div className="p-2 rounded bg-[#111827] border border-white/10">
                            <dt className="text-[10px] text-slate-400">Ukuran File</dt>
                            <dd className="font-mono text-white tabular-nums">
                              {formatFileSize(renderedInspection.sizeBytes)}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="font-mono text-[10px] text-emerald-300 truncate max-w-[200px]">
                          {renderedInspection.file.name}
                        </span>
                        <a
                          href={renderedInspection.objectUrl}
                          download={renderedInspection.file.name}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Unduh Salinan</span>
                        </a>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Explicit Bypass Option: Upload pre-rendered video without template */}
              <div className="p-3.5 rounded-md border border-white/10 bg-[#0B0F17] space-y-3">
                <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowBypassRender}
                    onChange={(e) => setAllowBypassRender(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#111827] text-sky-500"
                  />
                  <span>
                    <strong className="text-white">Unggah video jadi tanpa template</strong> (lewati proses render kompositor — hanya centang jika Anda sudah mengedit video 9:16 lengkap dengan suara di aplikasi eksternal).
                  </span>
                </label>

                {allowBypassRender && (
                  <div className="space-y-3 pt-2 border-t border-white/10">
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDraggingBypassFile(true);
                      }}
                      onDragLeave={() => setIsDraggingBypassFile(false)}
                      onDrop={handleBypassDrop}
                      onClick={() => bypassFileInputRef.current?.click()}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          bypassFileInputRef.current?.click();
                        }
                      }}
                      className={`p-4 rounded-lg border-2 border-dashed transition-colors cursor-pointer text-center space-y-1.5 ${
                        isDraggingBypassFile
                          ? 'border-sky-400 bg-sky-500/10'
                          : 'border-white/15 bg-[#111827] hover:border-white/30'
                      }`}
                    >
                      <input
                        ref={bypassFileInputRef}
                        type="file"
                        accept="video/mp4,video/webm"
                        onChange={handleBypassFileChange}
                        className="hidden"
                      />
                      <FileVideo className="w-6 h-6 text-sky-400 mx-auto" />
                      <p className="text-xs font-semibold text-white">
                        Pilih file video jadi 9:16 (MP4 / WebM)
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Validasi keras anti-landscape tetap aktif: video 16:9 akan diblokir otomatis.
                      </p>
                    </div>

                    {bypassError && (
                      <div className="p-3 rounded border border-red-500/40 bg-red-950/35 text-xs text-red-200 flex items-start gap-2">
                        <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                        <span>{bypassError}</span>
                      </div>
                    )}

                    {bypassInspection && (
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 p-3.5 rounded-lg border border-white/10 bg-[#111827]">
                        <div className="sm:col-span-5 flex justify-center">
                          <div className="w-32 aspect-[9/16] rounded-md overflow-hidden bg-black border border-white/15">
                            <video
                              src={bypassInspection.objectUrl}
                              controls
                              playsInline
                              className="w-full h-full object-contain"
                            />
                          </div>
                        </div>
                        <div className="sm:col-span-7 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white truncate">
                              {bypassInspection.file.name}
                            </span>
                            <span
                              className={`px-2 py-0.5 text-[10px] font-bold rounded border shrink-0 ${
                                bypassInspection.isValidShorts
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                  : 'border-red-500/40 bg-red-500/15 text-red-300'
                              }`}
                            >
                              {bypassInspection.isValidShorts ? '✅ Vertikal 9:16' : '❌ Bukan Shorts'}
                            </span>
                          </div>
                          <dl className="grid grid-cols-2 gap-2 text-xs">
                            <div className="p-2 rounded bg-[#0B0F17] border border-white/5">
                              <dt className="text-[10px] text-slate-400">Resolusi</dt>
                              <dd className="font-mono text-white tabular-nums">
                                {bypassInspection.width}×{bypassInspection.height}
                              </dd>
                            </div>
                            <div className="p-2 rounded bg-[#0B0F17] border border-white/5">
                              <dt className="text-[10px] text-slate-400">Durasi</dt>
                              <dd className="font-mono text-white tabular-nums">
                                {bypassInspection.durationSec.toFixed(1)} dtk
                              </dd>
                            </div>
                          </dl>
                          {bypassInspection.blockingReasons.length > 0 && (
                            <div className="p-2.5 rounded border border-red-500/50 bg-red-950/50 text-xs text-red-200 space-y-1">
                              {bypassInspection.blockingReasons.map((reason) => (
                                <p key={reason}>⛔ {reason}</p>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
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
                      Naskah Narasi / Subtitle di Video (Target 35–55 detik)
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
                    : isItemAutoProcessing
                    ? 'Berita ini sedang diproses oleh antrean Auto-Pilot...'
                    : rendering
                    ? 'Sedang merender video Shorts 9:16...'
                    : !activeUploadInspection
                    ? allowBypassRender
                      ? 'Pilih file video jadi 9:16 untuk mengaktifkan tombol kirim.'
                      : 'Klik "Render Video Shorts (Tema + Suara)" terlebih dahulu — file hasil render yang akan dikirim.'
                    : !activeUploadInspection.isValidShorts
                    ? 'Upload diblokir oleh validasi anti-landscape 9:16.'
                    : allowBypassRender
                    ? `Siap kirim file video jadi (${activeUploadInspection.width}×${activeUploadInspection.height}).`
                    : `Siap kirim video hasil render tema + suara (${activeUploadInspection.width}×${activeUploadInspection.height}, ${activeUploadInspection.durationSec.toFixed(1)} dtk).`}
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
