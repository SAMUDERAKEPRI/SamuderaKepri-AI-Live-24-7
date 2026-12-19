import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Unsubscribe,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  BROADCAST_LIMITS,
  BroadcastSettings,
  DEFAULT_BROADCAST_SETTINGS,
  PresenterVoice,
} from '../types/broadcast';
import {
  AutoFilterMode,
  AutoPrivacyStatus,
  DEFAULT_YOUTUBE_SHORTS_SETTINGS,
  SHORTS_LIMITS,
  ShortsUploadStatus,
  YouTubeDailyQuotaRecord,
  YouTubePrivacyStatus,
  YouTubeShortsSettings,
  YouTubeUploadRecord,
} from '../types/shorts';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const BOOTSTRAPPED_ADMIN_EMAIL = 'ronnypaslan@gmail.com';
const SETTINGS_COLLECTION = 'settings';
const SETTINGS_DOC_ID = 'ailive';
const SETTINGS_PATH = `${SETTINGS_COLLECTION}/${SETTINGS_DOC_ID}`;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

function normalizeVoice(val: unknown): PresenterVoice {
  if (
    val === 'id-ID-RonnyPaslan' ||
    val === 'id-ID-GadisNeural' ||
    val === 'duo'
  ) {
    return val;
  }
  if (val === 'id-ID-ArdiNeural' || val === 'ronny_paslan') {
    return 'id-ID-RonnyPaslan';
  }
  return 'duo';
}

function defaultNameForVoice(voice: PresenterVoice): string {
  if (voice === 'id-ID-RonnyPaslan') return 'Ronny Paslan';
  if (voice === 'id-ID-GadisNeural') return 'Gadis';
  return 'Gadis & Ronny Paslan';
}

function normalizeSettings(raw: Record<string, unknown> | undefined): BroadcastSettings {
  if (!raw) return { ...DEFAULT_BROADCAST_SETTINGS };

  const mode = raw.mode === 'hls' ? 'hls' : 'ai_studio';
  const presenterVoice = normalizeVoice(raw.presenterVoice);

  return {
    mode,
    hlsUrl: typeof raw.hlsUrl === 'string' ? raw.hlsUrl.slice(0, BROADCAST_LIMITS.hlsUrlMaxLength) : '',
    tickerText:
      typeof raw.tickerText === 'string'
        ? raw.tickerText.slice(0, BROADCAST_LIMITS.tickerTextMaxLength)
        : '',
    presenterVoice,
    presenterName:
      typeof raw.presenterName === 'string' &&
      raw.presenterName.trim().length >= BROADCAST_LIMITS.presenterNameMinLength
        ? raw.presenterName.trim().slice(0, BROADCAST_LIMITS.presenterNameMaxLength)
        : defaultNameForVoice(presenterVoice),
    studioTagline:
      typeof raw.studioTagline === 'string'
        ? raw.studioTagline.slice(0, BROADCAST_LIMITS.studioTaglineMaxLength)
        : DEFAULT_BROADCAST_SETTINGS.studioTagline,
    updatedAt: raw.updatedAt,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined,
  };
}

export function subscribeBroadcastSettings(
  onUpdate: (settings: BroadcastSettings) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const ref = doc(db, SETTINGS_COLLECTION, SETTINGS_DOC_ID);
  return onSnapshot(
    ref,
    (snapshot) => {
      if (!snapshot.exists()) {
        onUpdate({ ...DEFAULT_BROADCAST_SETTINGS });
        return;
      }
      onUpdate(normalizeSettings(snapshot.data() as Record<string, unknown>));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, SETTINGS_PATH);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function fetchBroadcastSettingsOnce(): Promise<BroadcastSettings> {
  const ref = doc(db, SETTINGS_COLLECTION, SETTINGS_DOC_ID);
  try {
    const snapshot = await getDoc(ref);
    if (!snapshot.exists()) {
      return { ...DEFAULT_BROADCAST_SETTINGS };
    }
    return normalizeSettings(snapshot.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, SETTINGS_PATH);
  }
}

export function validateBroadcastSettingsInput(input: BroadcastSettings): string | null {
  const hlsUrl = input.hlsUrl.trim();
  if (hlsUrl.length > BROADCAST_LIMITS.hlsUrlMaxLength) {
    return `URL HLS maksimal ${BROADCAST_LIMITS.hlsUrlMaxLength} karakter.`;
  }
  if (!BROADCAST_LIMITS.hlsUrlPattern.test(hlsUrl)) {
    return 'URL HLS harus diawali http:// atau https:// atau dikosongkan.';
  }
  if (input.mode === 'hls' && !hlsUrl) {
    return 'Masukkan URL stream .m3u8 terlebih dahulu untuk mengaktifkan mode HLS.';
  }
  if (input.tickerText.trim().length > BROADCAST_LIMITS.tickerTextMaxLength) {
    return `Teks ticker maksimal ${BROADCAST_LIMITS.tickerTextMaxLength} karakter.`;
  }
  const cleanName = input.presenterName.trim();
  if (
    cleanName.length < BROADCAST_LIMITS.presenterNameMinLength ||
    cleanName.length > BROADCAST_LIMITS.presenterNameMaxLength
  ) {
    return `Nama presenter harus ${BROADCAST_LIMITS.presenterNameMinLength} sampai ${BROADCAST_LIMITS.presenterNameMaxLength} karakter.`;
  }
  if (input.studioTagline.trim().length > BROADCAST_LIMITS.studioTaglineMaxLength) {
    return `Tagline studio maksimal ${BROADCAST_LIMITS.studioTaglineMaxLength} karakter.`;
  }
  return null;
}

export async function saveBroadcastSettings(
  input: BroadcastSettings,
  user: User
): Promise<void> {
  const validationError = validateBroadcastSettingsInput(input);
  if (validationError) {
    throw new Error(validationError);
  }

  const sanitized: BroadcastSettings = {
    mode: input.mode === 'hls' ? 'hls' : 'ai_studio',
    hlsUrl: input.hlsUrl.trim().slice(0, BROADCAST_LIMITS.hlsUrlMaxLength),
    tickerText: input.tickerText.trim().slice(0, BROADCAST_LIMITS.tickerTextMaxLength),
    presenterVoice: normalizeVoice(input.presenterVoice),
    presenterName: input.presenterName.trim().slice(0, BROADCAST_LIMITS.presenterNameMaxLength),
    studioTagline: input.studioTagline.trim().slice(0, BROADCAST_LIMITS.studioTaglineMaxLength),
    updatedAt: serverTimestamp(),
    updatedBy: user.uid,
  };

  const ref = doc(db, SETTINGS_COLLECTION, SETTINGS_DOC_ID);
  try {
    await setDoc(ref, sanitized);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, SETTINGS_PATH);
  }
}

export async function checkIsAdmin(user: User | null): Promise<boolean> {
  if (!user) return false;
  if (user.email === BOOTSTRAPPED_ADMIN_EMAIL && user.emailVerified) {
    return true;
  }
  const adminPath = `admins/${user.uid}`;
  try {
    const adminDoc = await getDoc(doc(db, 'admins', user.uid));
    return adminDoc.exists() && adminDoc.data()?.role === 'admin';
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.GET, adminPath);
    } catch {
      return false;
    }
  }
}

// --- YouTube Shorts Settings (settings/youtube_shorts) ---

const SHORTS_SETTINGS_DOC_ID = 'youtube_shorts';
const SHORTS_SETTINGS_PATH = `${SETTINGS_COLLECTION}/${SHORTS_SETTINGS_DOC_ID}`;
const YOUTUBE_UPLOADS_COLLECTION = 'youtubeUploads';
const YOUTUBE_DAILY_QUOTAS_COLLECTION = 'youtubeDailyQuotas';

function normalizePrivacyStatus(val: unknown): YouTubePrivacyStatus {
  if (val === 'private' || val === 'public' || val === 'unlisted') {
    return val;
  }
  return DEFAULT_YOUTUBE_SHORTS_SETTINGS.defaultPrivacyStatus;
}

function normalizeAutoPrivacyStatus(val: unknown): AutoPrivacyStatus {
  if (val === 'public' || val === 'unlisted') {
    return val;
  }
  return DEFAULT_YOUTUBE_SHORTS_SETTINGS.autoPrivacyStatus;
}

function normalizeAutoFilterMode(val: unknown): AutoFilterMode {
  if (val === 'today_wib' || val === 'after_date' || val === 'newest_only') {
    return val;
  }
  return DEFAULT_YOUTUBE_SHORTS_SETTINGS.autoFilterMode;
}

function normalizeAutoMinDate(val: unknown): string {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (SHORTS_LIMITS.datePattern.test(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_YOUTUBE_SHORTS_SETTINGS.autoMinPublishedDate;
}

function normalizeShortsSettings(raw: Record<string, unknown> | undefined): YouTubeShortsSettings {
  if (!raw) return { ...DEFAULT_YOUTUBE_SHORTS_SETTINGS };

  const rawQuota = Number(raw.dailyQuotaLimit);
  const dailyQuotaLimit = Number.isInteger(rawQuota)
    ? Math.min(SHORTS_LIMITS.dailyQuotaMax, Math.max(SHORTS_LIMITS.dailyQuotaMin, rawQuota))
    : DEFAULT_YOUTUBE_SHORTS_SETTINGS.dailyQuotaLimit;

  const rawMaxAuto = Number(raw.maxAutoPerDay);
  const maxAutoPerDay = Number.isInteger(rawMaxAuto)
    ? Math.min(SHORTS_LIMITS.dailyQuotaMax, Math.max(SHORTS_LIMITS.dailyQuotaMin, rawMaxAuto))
    : DEFAULT_YOUTUBE_SHORTS_SETTINGS.maxAutoPerDay;

  const rawDuration = Number(raw.maxDurationSec);
  const maxDurationSec = Number.isInteger(rawDuration)
    ? Math.min(
        SHORTS_LIMITS.maxDurationMaxSec,
        Math.max(SHORTS_LIMITS.maxDurationMinSec, rawDuration)
      )
    : DEFAULT_YOUTUBE_SHORTS_SETTINGS.maxDurationSec;

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_YOUTUBE_SHORTS_SETTINGS.enabled,
    processingMode:
      raw.processingMode === 'queue_ready' ? 'queue_ready' : 'manual_approval',
    channelHandle:
      typeof raw.channelHandle === 'string' && raw.channelHandle.trim()
        ? raw.channelHandle.trim().slice(0, SHORTS_LIMITS.channelHandleMaxLength)
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.channelHandle,
    playlistName:
      typeof raw.playlistName === 'string' && raw.playlistName.trim()
        ? raw.playlistName.trim().slice(0, SHORTS_LIMITS.playlistNameMaxLength)
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.playlistName,
    playlistId:
      typeof raw.playlistId === 'string'
        ? raw.playlistId.trim().slice(0, SHORTS_LIMITS.playlistIdMaxLength)
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.playlistId,
    defaultPrivacyStatus: normalizePrivacyStatus(raw.defaultPrivacyStatus),
    defaultContainsSyntheticMedia:
      typeof raw.defaultContainsSyntheticMedia === 'boolean'
        ? raw.defaultContainsSyntheticMedia
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.defaultContainsSyntheticMedia,
    dailyQuotaLimit,
    maxDurationSec,
    defaultHashtags:
      typeof raw.defaultHashtags === 'string'
        ? raw.defaultHashtags.slice(0, SHORTS_LIMITS.defaultHashtagsMaxLength)
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.defaultHashtags,
    defaultTags:
      typeof raw.defaultTags === 'string'
        ? raw.defaultTags.slice(0, SHORTS_LIMITS.defaultTagsMaxLength)
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.defaultTags,
    descriptionFooter:
      typeof raw.descriptionFooter === 'string'
        ? raw.descriptionFooter.slice(0, SHORTS_LIMITS.descriptionFooterMaxLength)
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.descriptionFooter,
    uploadApiUrl:
      typeof raw.uploadApiUrl === 'string'
        ? raw.uploadApiUrl.slice(0, SHORTS_LIMITS.uploadApiUrlMaxLength)
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.uploadApiUrl,
    autoPublishEnabled:
      typeof raw.autoPublishEnabled === 'boolean'
        ? raw.autoPublishEnabled
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.autoPublishEnabled,
    autoPrivacyStatus: normalizeAutoPrivacyStatus(raw.autoPrivacyStatus),
    maxAutoPerDay,
    autoOnlyLatestDate:
      typeof raw.autoOnlyLatestDate === 'boolean'
        ? raw.autoOnlyLatestDate
        : DEFAULT_YOUTUBE_SHORTS_SETTINGS.autoOnlyLatestDate,
    autoFilterMode: normalizeAutoFilterMode(raw.autoFilterMode),
    autoMinPublishedDate: normalizeAutoMinDate(raw.autoMinPublishedDate),
    updatedAt: raw.updatedAt,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined,
  };
}

export function subscribeYouTubeShortsSettings(
  onUpdate: (settings: YouTubeShortsSettings) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const ref = doc(db, SETTINGS_COLLECTION, SHORTS_SETTINGS_DOC_ID);
  return onSnapshot(
    ref,
    (snapshot) => {
      if (!snapshot.exists()) {
        onUpdate({ ...DEFAULT_YOUTUBE_SHORTS_SETTINGS });
        return;
      }
      onUpdate(normalizeShortsSettings(snapshot.data() as Record<string, unknown>));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, SHORTS_SETTINGS_PATH);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function fetchYouTubeShortsSettingsOnce(): Promise<YouTubeShortsSettings> {
  const ref = doc(db, SETTINGS_COLLECTION, SHORTS_SETTINGS_DOC_ID);
  try {
    const snapshot = await getDoc(ref);
    if (!snapshot.exists()) {
      return { ...DEFAULT_YOUTUBE_SHORTS_SETTINGS };
    }
    return normalizeShortsSettings(snapshot.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, SHORTS_SETTINGS_PATH);
  }
}

export function validateYouTubeShortsSettingsInput(input: YouTubeShortsSettings): string | null {
  const channelHandle = input.channelHandle.trim();
  if (!channelHandle || channelHandle.length > SHORTS_LIMITS.channelHandleMaxLength) {
    return `Handle channel wajib diisi (maksimal ${SHORTS_LIMITS.channelHandleMaxLength} karakter).`;
  }
  const playlistName = input.playlistName.trim();
  if (!playlistName || playlistName.length > SHORTS_LIMITS.playlistNameMaxLength) {
    return `Nama playlist wajib diisi (maksimal ${SHORTS_LIMITS.playlistNameMaxLength} karakter).`;
  }
  if (input.playlistId.trim().length > SHORTS_LIMITS.playlistIdMaxLength) {
    return `ID playlist maksimal ${SHORTS_LIMITS.playlistIdMaxLength} karakter.`;
  }
  if (
    !Number.isInteger(input.dailyQuotaLimit) ||
    input.dailyQuotaLimit < SHORTS_LIMITS.dailyQuotaMin ||
    input.dailyQuotaLimit > SHORTS_LIMITS.dailyQuotaMax
  ) {
    return `Batas kuota harian harus bilangan bulat antara ${SHORTS_LIMITS.dailyQuotaMin} sampai ${SHORTS_LIMITS.dailyQuotaMax}.`;
  }
  if (
    !Number.isInteger(input.maxAutoPerDay) ||
    input.maxAutoPerDay < SHORTS_LIMITS.dailyQuotaMin ||
    input.maxAutoPerDay > SHORTS_LIMITS.dailyQuotaMax
  ) {
    return `Batas Auto-Publish per hari harus bilangan bulat antara ${SHORTS_LIMITS.dailyQuotaMin} sampai ${SHORTS_LIMITS.dailyQuotaMax}.`;
  }
  const minDate = (input.autoMinPublishedDate || '').trim();
  if (!SHORTS_LIMITS.datePattern.test(minDate)) {
    return 'Format tanggal mulai filter Auto-Publish harus YYYY-MM-DD (misal 2026-12-18).';
  }
  if (
    !Number.isInteger(input.maxDurationSec) ||
    input.maxDurationSec < SHORTS_LIMITS.maxDurationMinSec ||
    input.maxDurationSec > SHORTS_LIMITS.maxDurationMaxSec
  ) {
    return `Durasi maksimal Shorts harus antara ${SHORTS_LIMITS.maxDurationMinSec} sampai ${SHORTS_LIMITS.maxDurationMaxSec} detik.`;
  }
  if (input.defaultHashtags.trim().length > SHORTS_LIMITS.defaultHashtagsMaxLength) {
    return `Hashtag default maksimal ${SHORTS_LIMITS.defaultHashtagsMaxLength} karakter.`;
  }
  if (input.defaultTags.trim().length > SHORTS_LIMITS.defaultTagsMaxLength) {
    return `Tags default maksimal ${SHORTS_LIMITS.defaultTagsMaxLength} karakter.`;
  }
  if (input.descriptionFooter.trim().length > SHORTS_LIMITS.descriptionFooterMaxLength) {
    return `Footer deskripsi maksimal ${SHORTS_LIMITS.descriptionFooterMaxLength} karakter.`;
  }
  const uploadApiUrl = input.uploadApiUrl.trim();
  if (uploadApiUrl.length > SHORTS_LIMITS.uploadApiUrlMaxLength) {
    return `URL backend upload maksimal ${SHORTS_LIMITS.uploadApiUrlMaxLength} karakter.`;
  }
  if (!SHORTS_LIMITS.urlPattern.test(uploadApiUrl)) {
    return 'URL backend upload harus diawali http:// atau https:// atau dikosongkan.';
  }
  return null;
}

export async function saveYouTubeShortsSettings(
  input: YouTubeShortsSettings,
  user: User
): Promise<void> {
  const validationError = validateYouTubeShortsSettingsInput(input);
  if (validationError) {
    throw new Error(validationError);
  }

  const sanitized: YouTubeShortsSettings = {
    enabled: Boolean(input.enabled),
    processingMode: input.processingMode === 'queue_ready' ? 'queue_ready' : 'manual_approval',
    channelHandle: input.channelHandle.trim().slice(0, SHORTS_LIMITS.channelHandleMaxLength),
    playlistName: input.playlistName.trim().slice(0, SHORTS_LIMITS.playlistNameMaxLength),
    playlistId: input.playlistId.trim().slice(0, SHORTS_LIMITS.playlistIdMaxLength),
    defaultPrivacyStatus: normalizePrivacyStatus(input.defaultPrivacyStatus),
    defaultContainsSyntheticMedia: Boolean(input.defaultContainsSyntheticMedia),
    dailyQuotaLimit: Math.trunc(input.dailyQuotaLimit),
    maxDurationSec: Math.trunc(input.maxDurationSec),
    defaultHashtags: input.defaultHashtags.trim().slice(0, SHORTS_LIMITS.defaultHashtagsMaxLength),
    defaultTags: input.defaultTags.trim().slice(0, SHORTS_LIMITS.defaultTagsMaxLength),
    descriptionFooter: input.descriptionFooter
      .trim()
      .slice(0, SHORTS_LIMITS.descriptionFooterMaxLength),
    uploadApiUrl: input.uploadApiUrl.trim().slice(0, SHORTS_LIMITS.uploadApiUrlMaxLength),
    autoPublishEnabled: Boolean(input.autoPublishEnabled),
    autoPrivacyStatus: normalizeAutoPrivacyStatus(input.autoPrivacyStatus),
    maxAutoPerDay: Math.trunc(input.maxAutoPerDay),
    autoOnlyLatestDate: Boolean(input.autoOnlyLatestDate),
    autoFilterMode: normalizeAutoFilterMode(input.autoFilterMode),
    autoMinPublishedDate: normalizeAutoMinDate(input.autoMinPublishedDate),
    updatedAt: serverTimestamp(),
    updatedBy: user.uid,
  };

  const ref = doc(db, SETTINGS_COLLECTION, SHORTS_SETTINGS_DOC_ID);
  try {
    await setDoc(ref, sanitized);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, SHORTS_SETTINGS_PATH);
  }
}

// --- YouTube Upload History (youtubeUploads/{newsId}) ---

const VALID_UPLOAD_STATUSES: ShortsUploadStatus[] = [
  'Belum Siap',
  'Draft',
  'Unlisted',
  'Private',
  'Sudah Tayang',
  'Gagal',
];

function normalizeUploadStatus(val: unknown): ShortsUploadStatus {
  if (typeof val === 'string' && (VALID_UPLOAD_STATUSES as string[]).includes(val)) {
    return val as ShortsUploadStatus;
  }
  return 'Belum Siap';
}

function normalizeUploadRecord(
  docId: string,
  raw: Record<string, unknown>
): YouTubeUploadRecord {
  return {
    newsId: typeof raw.newsId === 'string' ? raw.newsId : docId,
    newsTitle: typeof raw.newsTitle === 'string' ? raw.newsTitle : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    narration: typeof raw.narration === 'string' ? raw.narration : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    tags: typeof raw.tags === 'string' ? raw.tags : '',
    hashtags: typeof raw.hashtags === 'string' ? raw.hashtags : '',
    playlistName: typeof raw.playlistName === 'string' ? raw.playlistName : '',
    playlistId: typeof raw.playlistId === 'string' ? raw.playlistId : '',
    sourceUrl: typeof raw.sourceUrl === 'string' ? raw.sourceUrl : '',
    privacyStatus: normalizePrivacyStatus(raw.privacyStatus),
    containsSyntheticMedia:
      typeof raw.containsSyntheticMedia === 'boolean' ? raw.containsSyntheticMedia : true,
    status: normalizeUploadStatus(raw.status),
    aspectRatio: '9:16',
    width: typeof raw.width === 'number' ? raw.width : 0,
    height: typeof raw.height === 'number' ? raw.height : 0,
    durationSec: typeof raw.durationSec === 'number' ? raw.durationSec : 0,
    youtubeVideoId: typeof raw.youtubeVideoId === 'string' ? raw.youtubeVideoId : '',
    youtubeUrl: typeof raw.youtubeUrl === 'string' ? raw.youtubeUrl : '',
    errorMessage: typeof raw.errorMessage === 'string' ? raw.errorMessage : '',
    uploadedDayWib: typeof raw.uploadedDayWib === 'string' ? raw.uploadedDayWib : '',
    uploadedAt: raw.uploadedAt,
    updatedAt: raw.updatedAt,
    uploadedBy: typeof raw.uploadedBy === 'string' ? raw.uploadedBy : undefined,
  };
}

export async function fetchYouTubeUploadsMap(): Promise<Record<string, YouTubeUploadRecord>> {
  try {
    const q = query(
      collection(db, YOUTUBE_UPLOADS_COLLECTION),
      where('aspectRatio', '==', '9:16'),
      limit(100)
    );
    const snapshot = await getDocs(q);
    const map: Record<string, YouTubeUploadRecord> = {};
    snapshot.forEach((docSnap) => {
      map[docSnap.id] = normalizeUploadRecord(
        docSnap.id,
        docSnap.data() as Record<string, unknown>
      );
    });
    return map;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, YOUTUBE_UPLOADS_COLLECTION);
  }
}

export async function saveYouTubeUploadRecord(
  record: Omit<YouTubeUploadRecord, 'uploadedAt' | 'updatedAt' | 'uploadedBy'>,
  user: User
): Promise<void> {
  const cleanId = String(record.newsId).trim();
  const path = `${YOUTUBE_UPLOADS_COLLECTION}/${cleanId}`;
  const ref = doc(db, YOUTUBE_UPLOADS_COLLECTION, cleanId);

  const sanitizedMutable = {
    newsTitle: record.newsTitle.trim().slice(0, 300),
    title: record.title.trim().slice(0, SHORTS_LIMITS.titleMaxLength),
    narration: record.narration.trim().slice(0, SHORTS_LIMITS.narrationMaxLength),
    description: record.description.trim().slice(0, SHORTS_LIMITS.descriptionMaxLength),
    tags: record.tags.trim().slice(0, SHORTS_LIMITS.tagsMaxLength),
    hashtags: record.hashtags.trim().slice(0, SHORTS_LIMITS.hashtagsMaxLength),
    playlistName: record.playlistName.trim().slice(0, SHORTS_LIMITS.playlistNameMaxLength),
    playlistId: record.playlistId.trim().slice(0, SHORTS_LIMITS.playlistIdMaxLength),
    sourceUrl: SHORTS_LIMITS.urlPattern.test(record.sourceUrl.trim())
      ? record.sourceUrl.trim().slice(0, 500)
      : '',
    privacyStatus: normalizePrivacyStatus(record.privacyStatus),
    containsSyntheticMedia: Boolean(record.containsSyntheticMedia),
    status: normalizeUploadStatus(record.status),
    aspectRatio: '9:16' as const,
    width: Math.max(0, Math.round(record.width)),
    height: Math.max(0, Math.round(record.height)),
    durationSec: Math.max(0, Math.min(180, Number(record.durationSec.toFixed(2)))),
    youtubeVideoId: record.youtubeVideoId.trim().slice(0, 64),
    youtubeUrl: SHORTS_LIMITS.urlPattern.test(record.youtubeUrl.trim())
      ? record.youtubeUrl.trim().slice(0, 500)
      : '',
    errorMessage: record.errorMessage.trim().slice(0, 500),
    uploadedDayWib: record.uploadedDayWib.trim().slice(0, 20),
    updatedAt: serverTimestamp(),
    uploadedBy: user.uid,
  };

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        newsId: cleanId,
        ...sanitizedMutable,
        uploadedAt: serverTimestamp(),
      });
    } else {
      const existingData = existingSnap.data() as Record<string, unknown>;
      const lockedVideoId =
        typeof existingData.youtubeVideoId === 'string' && existingData.youtubeVideoId.trim()
          ? existingData.youtubeVideoId.trim()
          : sanitizedMutable.youtubeVideoId;
      await updateDoc(ref, {
        ...sanitizedMutable,
        youtubeVideoId: lockedVideoId,
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchYouTubeUploadById(
  newsId: string
): Promise<YouTubeUploadRecord | null> {
  const cleanId = String(newsId).trim();
  const path = `${YOUTUBE_UPLOADS_COLLECTION}/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, YOUTUBE_UPLOADS_COLLECTION, cleanId));
    if (!snap.exists()) return null;
    return normalizeUploadRecord(snap.id, snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

// --- Daily YouTube Quota Counter (youtubeDailyQuotas/{dateWib}) ---

function defaultDailyQuota(dateWib: string): YouTubeDailyQuotaRecord {
  return {
    dateWib,
    count: 0,
    autoCount: 0,
    manualCount: 0,
    lastVideoId: '',
    lastNewsId: '',
  };
}

function normalizeDailyQuota(
  dateWib: string,
  raw: Record<string, unknown> | undefined
): YouTubeDailyQuotaRecord {
  if (!raw) return defaultDailyQuota(dateWib);
  return {
    dateWib: typeof raw.dateWib === 'string' ? raw.dateWib : dateWib,
    count: Number.isInteger(Number(raw.count)) ? Math.max(0, Number(raw.count)) : 0,
    autoCount: Number.isInteger(Number(raw.autoCount)) ? Math.max(0, Number(raw.autoCount)) : 0,
    manualCount: Number.isInteger(Number(raw.manualCount)) ? Math.max(0, Number(raw.manualCount)) : 0,
    lastVideoId: typeof raw.lastVideoId === 'string' ? raw.lastVideoId : '',
    lastNewsId: typeof raw.lastNewsId === 'string' ? raw.lastNewsId : '',
    updatedAt: raw.updatedAt,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined,
  };
}

export function subscribeYouTubeDailyQuota(
  dateWib: string,
  onUpdate: (quota: YouTubeDailyQuotaRecord) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `${YOUTUBE_DAILY_QUOTAS_COLLECTION}/${dateWib}`;
  const ref = doc(db, YOUTUBE_DAILY_QUOTAS_COLLECTION, dateWib);
  return onSnapshot(
    ref,
    (snapshot) => {
      if (!snapshot.exists()) {
        onUpdate(defaultDailyQuota(dateWib));
        return;
      }
      onUpdate(normalizeDailyQuota(dateWib, snapshot.data() as Record<string, unknown>));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function fetchYouTubeDailyQuotaOnce(
  dateWib: string
): Promise<YouTubeDailyQuotaRecord> {
  const path = `${YOUTUBE_DAILY_QUOTAS_COLLECTION}/${dateWib}`;
  const ref = doc(db, YOUTUBE_DAILY_QUOTAS_COLLECTION, dateWib);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return defaultDailyQuota(dateWib);
    return normalizeDailyQuota(dateWib, snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function incrementYouTubeDailyQuota(
  params: {
    dateWib: string;
    isAuto: boolean;
    youtubeVideoId: string;
    newsId: string;
  },
  user: User
): Promise<YouTubeDailyQuotaRecord> {
  const cleanDate = params.dateWib.trim();
  const path = `${YOUTUBE_DAILY_QUOTAS_COLLECTION}/${cleanDate}`;
  const ref = doc(db, YOUTUBE_DAILY_QUOTAS_COLLECTION, cleanDate);

  try {
    const updated = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const prev = snap.exists()
        ? normalizeDailyQuota(cleanDate, snap.data() as Record<string, unknown>)
        : defaultDailyQuota(cleanDate);

      const nextCount = Math.min(20, prev.count + 1);
      const nextAutoCount = Math.min(20, prev.autoCount + (params.isAuto ? 1 : 0));
      const nextManualCount = Math.min(20, prev.manualCount + (params.isAuto ? 0 : 1));

      const payload = {
        dateWib: cleanDate,
        count: nextCount,
        autoCount: nextAutoCount,
        manualCount: nextManualCount,
        lastVideoId: params.youtubeVideoId.trim().slice(0, 64),
        lastNewsId: params.newsId.trim().slice(0, 128),
        updatedAt: serverTimestamp(),
        updatedBy: user.uid,
      };

      if (!snap.exists()) {
        tx.set(ref, payload);
      } else {
        tx.update(ref, payload);
      }

      return {
        dateWib: cleanDate,
        count: nextCount,
        autoCount: nextAutoCount,
        manualCount: nextManualCount,
        lastVideoId: payload.lastVideoId,
        lastNewsId: payload.lastNewsId,
      };
    });

    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}


