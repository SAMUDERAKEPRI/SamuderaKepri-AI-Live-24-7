import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  fetchYouTubeDailyQuotaOnce,
  fetchYouTubeUploadById,
  incrementYouTubeDailyQuota,
  saveYouTubeUploadRecord,
} from '../lib/firebase';
import { renderShortsVideo, ShortsRenderProgress } from '../lib/shortsCompositor';
import {
  AutoPublishEligibilitySummary,
  evaluateAutoPublishEligibility,
  generateShortsMetadata,
  getTodayWibDateKey,
  uploadVideoToShortsBackend,
} from '../lib/shortsMetadata';
import { loadStaticPlaylist } from '../lib/wordpress';
import {
  BroadcastPlaylist,
  PresenterVoice,
  resolveActivePresenter,
  STUDIO_FALLBACK_BACKDROPS,
} from '../types/broadcast';
import {
  AutoPublishLogEntry,
  statusFromPrivacy,
  YouTubeDailyQuotaRecord,
  YouTubeShortsSettings,
  YouTubeUploadRecord,
} from '../types/shorts';

interface UseAutoPublishShortsParams {
  user: User | null;
  isAdminUser: boolean;
  playlist: BroadcastPlaylist | null;
  shortsSettings: YouTubeShortsSettings;
  uploadsMap: Record<string, YouTubeUploadRecord>;
  dailyQuota: YouTubeDailyQuotaRecord;
  presenterVoice: PresenterVoice;
  presenterName: string;
  studioTickerText?: string;
  onUploadRecordSaved: (record: YouTubeUploadRecord) => void;
  onPlaylistRefreshed: (nextPlaylist: BroadcastPlaylist) => void;
}

function toSafeDocId(rawId: string | number): string {
  const cleaned = String(rawId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || 'news_item';
}

function formatWibTimeLabel(): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date());
}

export interface AutoPublishPipelineState {
  statusLabel: string;
  isProcessing: boolean;
  currentNewsId: string | null;
  currentNewsTitle: string | null;
  renderProgress: ShortsRenderProgress | null;
  lastSyncAt: string;
  logs: AutoPublishLogEntry[];
  eligibilitySummary: AutoPublishEligibilitySummary;
  syncAndRunNow: () => Promise<void>;
  retryFailedAndRun: () => Promise<void>;
}

const SYNC_INTERVAL_MS = 180_000; // Check GitHub -> Firebase Hosting playlist every 3 minutes

export function useAutoPublishShorts({
  user,
  isAdminUser,
  playlist,
  shortsSettings,
  uploadsMap,
  dailyQuota,
  presenterVoice,
  presenterName,
  studioTickerText,
  onUploadRecordSaved,
  onPlaylistRefreshed,
}: UseAutoPublishShortsParams): AutoPublishPipelineState {
  const [statusLabel, setStatusLabel] = useState<string>('Menunggu berita baru...');
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [currentNewsId, setCurrentNewsId] = useState<string | null>(null);
  const [currentNewsTitle, setCurrentNewsTitle] = useState<string | null>(null);
  const [renderProgress, setRenderProgress] = useState<ShortsRenderProgress | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<string>('');
  const [logs, setLogs] = useState<AutoPublishLogEntry[]>([
    {
      id: 'init-0',
      timestampLabel: formatWibTimeLabel(),
      level: 'info',
      message: 'Watcher Auto-Publish siap memantau antrean berita masuk.',
    },
  ]);

  // Keep fresh refs so sequential async queue always reads latest state without restarting mid-job
  const settingsRef = useRef(shortsSettings);
  const uploadsRef = useRef(uploadsMap);
  const playlistRef = useRef(playlist);
  const quotaRef = useRef(dailyQuota);
  const userRef = useRef(user);
  const isAdminRef = useRef(isAdminUser);
  const voiceRef = useRef(presenterVoice);
  const presenterNameRef = useRef(presenterName);
  const tickerRef = useRef(studioTickerText);

  settingsRef.current = shortsSettings;
  uploadsRef.current = uploadsMap;
  playlistRef.current = playlist;
  quotaRef.current = dailyQuota;
  userRef.current = user;
  isAdminRef.current = isAdminUser;
  voiceRef.current = presenterVoice;
  presenterNameRef.current = presenterName;
  tickerRef.current = studioTickerText;

  const isQueueLockedRef = useRef(false);
  const sessionFailedIdsRef = useRef<Set<string>>(new Set());
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastIdleLogKeyRef = useRef<string>('');

  const eligibilitySummary = useMemo(
    () =>
      evaluateAutoPublishEligibility(
        playlist?.items ?? [],
        uploadsMap,
        shortsSettings,
        getTodayWibDateKey()
      ),
    [playlist?.items, uploadsMap, shortsSettings]
  );

  const appendLog = useCallback(
    (entry: Omit<AutoPublishLogEntry, 'id' | 'timestampLabel'>) => {
      const next: AutoPublishLogEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestampLabel: formatWibTimeLabel(),
        ...entry,
      };
      setLogs((prev) => [next, ...prev].slice(0, 30));
    },
    []
  );

  // Abort active auto-render immediately if Auto-Pilot is turned OFF
  useEffect(() => {
    if (!shortsSettings.autoPublishEnabled) {
      if (isQueueLockedRef.current && abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      setStatusLabel('Auto-Pilot OFF — berita baru masuk sebagai Draft / Siap Manual');
    }
  }, [shortsSettings.autoPublishEnabled]);

  const processSequentialQueue = useCallback(async () => {
    if (isQueueLockedRef.current) return;
    const activeUser = userRef.current;
    if (!activeUser || !isAdminRef.current) return;

    const currentSettings = settingsRef.current;
    if (!currentSettings.autoPublishEnabled) {
      setStatusLabel('Auto-Pilot OFF — berita baru masuk sebagai Draft / Siap Manual');
      return;
    }

    if (!currentSettings.uploadApiUrl.trim()) {
      setStatusLabel('Menunggu URL Backend Relayer diisi di Pengaturan Shorts.');
      return;
    }

    const currentItems = playlistRef.current?.items ?? [];
    if (currentItems.length === 0) {
      setStatusLabel('Menunggu berita baru dari antrean siaran...');
      return;
    }

    const todayWib = getTodayWibDateKey();
    const maxAllowedToday = Math.min(
      currentSettings.maxAutoPerDay,
      currentSettings.dailyQuotaLimit
    );

    if (quotaRef.current.count >= maxAllowedToday) {
      setStatusLabel(
        `Kuota harian Auto-Publish tercapai (${quotaRef.current.count}/${maxAllowedToday}).`
      );
      return;
    }

    // Evaluate strict latest-date freshness & anti-duplicate rules BEFORE any rendering begins
    const evaluated = evaluateAutoPublishEligibility(
      currentItems,
      uploadsRef.current,
      currentSettings,
      todayWib
    );
    const pendingCandidates = evaluated.eligibleItems.filter(
      (entry) => !sessionFailedIdsRef.current.has(entry.docId)
    );

    if (pendingCandidates.length === 0) {
      const noFreshMsg = currentSettings.autoOnlyLatestDate
        ? `Tidak ada berita terbaru (${evaluated.activeRuleLabel}) — proses video dilewati agar tidak duplikat.`
        : 'Menunggu berita baru — seluruh berita siap sudah terunggah.';
      setStatusLabel(noFreshMsg);

      const idleKey = `${todayWib}|${currentSettings.autoOnlyLatestDate}|${currentSettings.autoFilterMode}|${currentSettings.autoMinPublishedDate}|${evaluated.latestDateInFeed}|${evaluated.skippedOldItems.length}|${evaluated.skippedUploadedItems.length}`;
      if (lastIdleLogKeyRef.current !== idleKey) {
        lastIdleLogKeyRef.current = idleKey;
        appendLog({
          level: 'info',
          message: `${noFreshMsg} (Dilewati lama: ${evaluated.skippedOldItems.length}, sudah tayang: ${evaluated.skippedUploadedItems.length}).`,
        });
      }
      return;
    }

    lastIdleLogKeyRef.current = '';
    isQueueLockedRef.current = true;
    setIsProcessing(true);

    try {
      for (const candidate of pendingCandidates) {
        const item = candidate.item;
        const i = candidate.originalIndex;
        const docId = candidate.docId;

        // Re-check Auto-Pilot switch before each item
        const latestSettings = settingsRef.current;
        if (!latestSettings.autoPublishEnabled) {
          appendLog({
            level: 'warning',
            message: 'Auto-Pilot dimatikan (OFF). Antrean otomatis dihentikan dengan aman.',
          });
          break;
        }

        if (
          uploadsRef.current[docId]?.youtubeVideoId ||
          sessionFailedIdsRef.current.has(docId) ||
          !item.audioUrl?.trim()
        ) {
          continue;
        }

        // Authoritative Firestore duplicate & daily quota check before rendering
        const freshExisting = await fetchYouTubeUploadById(docId);
        if (freshExisting?.youtubeVideoId) {
          onUploadRecordSaved(freshExisting);
          appendLog({
            level: 'info',
            newsId: docId,
            message: `Melewati ID ${docId} — sudah pernah terunggah ke YouTube (${freshExisting.youtubeVideoId}).`,
          });
          continue;
        }

        const freshQuota = await fetchYouTubeDailyQuotaOnce(todayWib);
        const latestCap = Math.min(
          latestSettings.maxAutoPerDay,
          latestSettings.dailyQuotaLimit
        );
        if (freshQuota.count >= latestCap) {
          const msg = `Batas kuota harian tercapai (${freshQuota.count}/${latestCap}). Auto-Publish berhenti hingga besok WIB.`;
          setStatusLabel(msg);
          appendLog({ level: 'warning', message: msg });
          break;
        }

        const controller = new AbortController();
        abortControllerRef.current = controller;

        setCurrentNewsId(docId);
        setCurrentNewsTitle(item.title);
        setRenderProgress({
          percent: 0,
          stage: 'Menyiapkan metadata & kompositor 9:16...',
          elapsedSec: 0,
          totalSec: 0,
        });

        const stepRenderMsg = `Sedang membuat audio & render video ID: ${docId}`;
        setStatusLabel(stepRenderMsg);
        appendLog({
          level: 'processing',
          newsId: docId,
          message: `${stepRenderMsg} (${candidate.publishedDayWib || 'WIB'}) — "${item.title.slice(0, 60)}..."`,
        });

        try {
          const meta = generateShortsMetadata(item, latestSettings);
          const segPresenter = resolveActivePresenter(
            item,
            i,
            voiceRef.current,
            presenterNameRef.current
          );

          const rendered = await renderShortsVideo({
            newsId: docId,
            title: meta.title || item.title,
            category: item.category || 'Kepulauan Riau',
            publishedAt: item.publishedAt || '',
            narrationText: meta.narration || item.script || item.title,
            tickerText: tickerRef.current?.trim() || undefined,
            presenterName: segPresenter.displayName,
            presenterRole: segPresenter.role,
            presenterPortraitUrl: segPresenter.portraitUrl,
            fallbackPortraitUrl: segPresenter.fallbackPortraitUrl,
            backgroundImageUrl: item.imageUrl,
            localBackgroundImageUrl: item.localImageUrl,
            fallbackBackdropUrl:
              STUDIO_FALLBACK_BACKDROPS[i % STUDIO_FALLBACK_BACKDROPS.length],
            ttsAudioUrl: item.audioUrl,
            maxDurationSec: latestSettings.maxDurationSec,
            channelHandle: latestSettings.channelHandle,
            monitorAudio: false,
            signal: controller.signal,
            onProgress: (prog) => setRenderProgress(prog),
          });

          if (!settingsRef.current.autoPublishEnabled || controller.signal.aborted) {
            appendLog({
              level: 'warning',
              newsId: docId,
              message: `Render ID ${docId} dibatalkan karena sakelar Auto-Pilot dimatikan.`,
            });
            break;
          }

          const targetPrivacy = settingsRef.current.autoPrivacyStatus;
          const uploadMsg = `Mengunggah ke YouTube (${targetPrivacy}) ID: ${docId}...`;
          setStatusLabel(uploadMsg);
          appendLog({ level: 'processing', newsId: docId, message: uploadMsg });

          const idToken = await activeUser.getIdToken();
          const uploadResp = await uploadVideoToShortsBackend({
            uploadApiUrl: settingsRef.current.uploadApiUrl,
            idToken,
            videoFile: rendered.file,
            newsId: docId,
            title: meta.title,
            description: meta.description,
            tags: meta.tags,
            hashtags: meta.hashtags,
            privacyStatus: targetPrivacy,
            containsSyntheticMedia: settingsRef.current.defaultContainsSyntheticMedia,
            playlistName: settingsRef.current.playlistName || 'Live AI Berita',
            playlistId: settingsRef.current.playlistId,
            sourceUrl: item.link || '',
            width: rendered.width,
            height: rendered.height,
            durationSec: rendered.durationSec,
          });

          const nextStatus = statusFromPrivacy(targetPrivacy);
          const savedRecord: Omit<
            YouTubeUploadRecord,
            'uploadedAt' | 'updatedAt' | 'uploadedBy'
          > = {
            newsId: docId,
            newsTitle: item.title,
            title: meta.title,
            narration: meta.narration,
            description: meta.description,
            tags: meta.tags,
            hashtags: meta.hashtags,
            playlistName: settingsRef.current.playlistName || 'Live AI Berita',
            playlistId: settingsRef.current.playlistId,
            sourceUrl: item.link || '',
            privacyStatus: targetPrivacy,
            containsSyntheticMedia: settingsRef.current.defaultContainsSyntheticMedia,
            status: nextStatus,
            aspectRatio: '9:16',
            width: rendered.width,
            height: rendered.height,
            durationSec: rendered.durationSec,
            youtubeVideoId: uploadResp.youtubeVideoId,
            youtubeUrl: uploadResp.youtubeUrl,
            errorMessage: '',
            uploadedDayWib: todayWib,
          };

          await saveYouTubeUploadRecord(savedRecord, activeUser);
          await incrementYouTubeDailyQuota(
            {
              dateWib: todayWib,
              isAuto: true,
              youtubeVideoId: uploadResp.youtubeVideoId,
              newsId: docId,
            },
            activeUser
          );

          onUploadRecordSaved({
            ...savedRecord,
            uploadedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            uploadedBy: activeUser.uid,
          });

          const successMsg = `Berhasil ${nextStatus} (ID ${docId}): ${uploadResp.youtubeVideoId}`;
          setStatusLabel(successMsg);
          appendLog({
            level: 'success',
            newsId: docId,
            youtubeUrl: uploadResp.youtubeUrl,
            message: successMsg,
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            appendLog({
              level: 'warning',
              newsId: docId,
              message: `Proses otomatis ID ${docId} dibatalkan.`,
            });
            break;
          }

          const errMsg =
            err instanceof Error ? err.message : 'Gagal memproses otomatis item Shorts.';
          sessionFailedIdsRef.current.add(docId);

          const failedRecord: Omit<
            YouTubeUploadRecord,
            'uploadedAt' | 'updatedAt' | 'uploadedBy'
          > = {
            newsId: docId,
            newsTitle: item.title,
            title: item.title.slice(0, 100),
            narration: item.script || '',
            description: '',
            tags: '',
            hashtags: '',
            playlistName: settingsRef.current.playlistName || 'Live AI Berita',
            playlistId: settingsRef.current.playlistId,
            sourceUrl: item.link || '',
            privacyStatus: settingsRef.current.autoPrivacyStatus,
            containsSyntheticMedia: settingsRef.current.defaultContainsSyntheticMedia,
            status: 'Gagal',
            aspectRatio: '9:16',
            width: 0,
            height: 0,
            durationSec: 0,
            youtubeVideoId: '',
            youtubeUrl: '',
            errorMessage: errMsg.slice(0, 500),
            uploadedDayWib: '',
          };

          try {
            await saveYouTubeUploadRecord(failedRecord, activeUser);
            onUploadRecordSaved({
              ...failedRecord,
              uploadedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              uploadedBy: activeUser.uid,
            });
          } catch {
            // Ignore secondary save error
          }

          setStatusLabel(`Gagal ID ${docId}: ${errMsg}`);
          appendLog({
            level: 'error',
            newsId: docId,
            message: `Gagal ID ${docId}: ${errMsg}`,
          });

          // If backend returned quota limit error, stop the rest of the queue immediately
          if (errMsg.toLowerCase().includes('kuota')) {
            break;
          }
        } finally {
          abortControllerRef.current = null;
        }
      }
    } finally {
      isQueueLockedRef.current = false;
      setIsProcessing(false);
      setCurrentNewsId(null);
      setCurrentNewsTitle(null);
      setRenderProgress(null);
      if (settingsRef.current.autoPublishEnabled) {
        setStatusLabel('Menunggu berita baru...');
      }
    }
  }, [appendLog, onUploadRecordSaved]);

  // Trigger Auto-Publish automatically when Auto-Pilot is ON or playlist / quota updates
  useEffect(() => {
    if (!user || !isAdminUser) return;
    if (!shortsSettings.autoPublishEnabled) return;
    void processSequentialQueue();
  }, [
    user,
    isAdminUser,
    shortsSettings.autoPublishEnabled,
    shortsSettings.autoPrivacyStatus,
    shortsSettings.maxAutoPerDay,
    shortsSettings.autoOnlyLatestDate,
    shortsSettings.autoFilterMode,
    shortsSettings.autoMinPublishedDate,
    playlist,
    dailyQuota.count,
    processSequentialQueue,
  ]);

  const syncPlaylistFromHosting = useCallback(
    async (manualTrigger = false) => {
      const freshPlaylist = await loadStaticPlaylist();
      const syncTime = formatWibTimeLabel();
      setLastSyncAt(syncTime);

      if (freshPlaylist) {
        onPlaylistRefreshed(freshPlaylist);
        if (manualTrigger) {
          appendLog({
            level: 'info',
            message: `Sinkronisasi playlist selesai (${freshPlaylist.items.length} berita diperiksa pada ${syncTime} WIB).`,
          });
        }
      }
    },
    [appendLog, onPlaylistRefreshed]
  );

  // Poll synced GitHub -> Firebase Hosting playlist periodically while Admin is open
  useEffect(() => {
    if (!user || !isAdminUser) return;
    setLastSyncAt(formatWibTimeLabel());
    const interval = window.setInterval(() => {
      void syncPlaylistFromHosting(false);
    }, SYNC_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [user, isAdminUser, syncPlaylistFromHosting]);

  const syncAndRunNow = useCallback(async () => {
    await syncPlaylistFromHosting(true);
    await processSequentialQueue();
  }, [processSequentialQueue, syncPlaylistFromHosting]);

  const retryFailedAndRun = useCallback(async () => {
    sessionFailedIdsRef.current.clear();
    appendLog({
      level: 'info',
      message: 'Antrean item gagal direset. Memeriksa ulang berita yang belum tayang...',
    });
    await syncPlaylistFromHosting(true);
    await processSequentialQueue();
  }, [appendLog, processSequentialQueue, syncPlaylistFromHosting]);

  return {
    statusLabel,
    isProcessing,
    currentNewsId,
    currentNewsTitle,
    renderProgress,
    lastSyncAt,
    logs,
    eligibilitySummary,
    syncAndRunNow,
    retryFailedAndRun,
  };
}
