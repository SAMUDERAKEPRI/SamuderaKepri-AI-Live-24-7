import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, User } from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  BROADCAST_LIMITS,
  BroadcastSettings,
  DEFAULT_BROADCAST_SETTINGS,
  PresenterVoice,
} from '../types/broadcast';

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
