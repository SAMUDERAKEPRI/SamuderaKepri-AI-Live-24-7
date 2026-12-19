export type ShortsProcessingMode = 'manual_approval' | 'queue_ready';

export type YouTubePrivacyStatus = 'private' | 'unlisted' | 'public';
export type AutoPrivacyStatus = 'public' | 'unlisted';
export type AutoFilterMode = 'today_wib' | 'after_date' | 'newest_only';

export type ShortsUploadStatus =
  | 'Belum Siap'
  | 'Draft'
  | 'Unlisted'
  | 'Private'
  | 'Sudah Tayang'
  | 'Gagal';

export interface YouTubeShortsSettings {
  enabled: boolean;
  processingMode: ShortsProcessingMode;
  channelHandle: string;
  playlistName: string;
  playlistId: string;
  defaultPrivacyStatus: YouTubePrivacyStatus;
  defaultContainsSyntheticMedia: boolean;
  dailyQuotaLimit: number;
  maxDurationSec: number;
  defaultHashtags: string;
  defaultTags: string;
  descriptionFooter: string;
  uploadApiUrl: string;
  autoPublishEnabled: boolean;
  autoPrivacyStatus: AutoPrivacyStatus;
  maxAutoPerDay: number;
  autoOnlyLatestDate: boolean;
  autoFilterMode: AutoFilterMode;
  autoMinPublishedDate: string;
  updatedAt?: unknown;
  updatedBy?: string;
}

export const SHORTS_LIMITS = {
  channelHandleMaxLength: 80,
  playlistNameMaxLength: 100,
  playlistIdMaxLength: 120,
  dailyQuotaMin: 1,
  dailyQuotaMax: 6,
  maxDurationMinSec: 15,
  maxDurationMaxSec: 180,
  defaultHashtagsMaxLength: 300,
  defaultTagsMaxLength: 500,
  descriptionFooterMaxLength: 1000,
  uploadApiUrlMaxLength: 500,
  urlPattern: /^(|https:\/\/.+|http:\/\/.+)$/,
  dateMaxLength: 10,
  datePattern: /^(|[0-9]{4}-[0-9]{2}-[0-9]{2})$/,
  titleMaxLength: 100,
  narrationMaxLength: 2000,
  descriptionMaxLength: 5000,
  tagsMaxLength: 500,
  hashtagsMaxLength: 300,
} as const;

export const DEFAULT_YOUTUBE_SHORTS_SETTINGS: YouTubeShortsSettings = {
  enabled: false,
  processingMode: 'manual_approval',
  channelHandle: '@samuderakepriTV',
  playlistName: 'Live AI Berita',
  playlistId: '',
  defaultPrivacyStatus: 'unlisted',
  defaultContainsSyntheticMedia: true,
  dailyQuotaLimit: 5,
  maxDurationSec: 60,
  defaultHashtags: '#Shorts #LiveAIBerita #SamuderaKepri #BeritaKepri',
  defaultTags:
    'SamuderaKepri, SamuderaKepri TV, Berita Kepri, Kepulauan Riau, Live AI Berita, Berita Terkini',
  descriptionFooter:
    'Sumber Berita Resmi: PT Media Samudera Kepri\nPortal Berita: https://samuderakepri.co.id\nSiaran TV AI 24/7: https://samuderakepri.net',
  uploadApiUrl: 'https://api.samuderakepri.co.id/api/youtube/upload',
  autoPublishEnabled: false,
  autoPrivacyStatus: 'unlisted',
  maxAutoPerDay: 5,
  autoOnlyLatestDate: true,
  autoFilterMode: 'today_wib',
  autoMinPublishedDate: '',
};

export interface YouTubeDailyQuotaRecord {
  dateWib: string;
  count: number;
  autoCount: number;
  manualCount: number;
  lastVideoId: string;
  lastNewsId: string;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface AutoPublishLogEntry {
  id: string;
  timestampLabel: string;
  level: 'info' | 'processing' | 'success' | 'warning' | 'error';
  message: string;
  newsId?: string;
  youtubeUrl?: string;
}

export interface YouTubeUploadRecord {
  newsId: string;
  newsTitle: string;
  title: string;
  narration: string;
  description: string;
  tags: string;
  hashtags: string;
  playlistName: string;
  playlistId: string;
  sourceUrl: string;
  privacyStatus: YouTubePrivacyStatus;
  containsSyntheticMedia: boolean;
  status: ShortsUploadStatus;
  aspectRatio: '9:16';
  width: number;
  height: number;
  durationSec: number;
  youtubeVideoId: string;
  youtubeUrl: string;
  errorMessage: string;
  uploadedDayWib: string;
  uploadedAt?: unknown;
  updatedAt?: unknown;
  uploadedBy?: string;
}

export interface ShortsEditableMetadata {
  title: string;
  narration: string;
  description: string;
  tags: string;
  hashtags: string;
  playlistName: string;
}

export interface VideoFileInspection {
  file: File;
  objectUrl: string;
  width: number;
  height: number;
  durationSec: number;
  sizeBytes: number;
  aspectRatioLabel: string;
  isVertical: boolean;
  isLandscapeOrSquare: boolean;
  isWithinDuration: boolean;
  isValidShorts: boolean;
  blockingReasons: string[];
}

export function statusFromPrivacy(privacyStatus: YouTubePrivacyStatus): ShortsUploadStatus {
  if (privacyStatus === 'public') return 'Sudah Tayang';
  if (privacyStatus === 'private') return 'Private';
  return 'Unlisted';
}
