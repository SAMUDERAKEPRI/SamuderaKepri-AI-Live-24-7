export type BroadcastMode = 'ai_studio' | 'hls';

export type SinglePresenterVoice =
  | 'id-ID-GadisNeural'
  | 'id-ID-ArdiNeural'
  | 'id-ID-RonnyPaslan'
  | 'ronny_paslan';

export type PresenterVoice = SinglePresenterVoice | 'duo';

export interface BroadcastSettings {
  mode: BroadcastMode;
  hlsUrl: string;
  tickerText: string;
  presenterVoice: PresenterVoice;
  presenterName: string;
  studioTagline: string;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface PlaylistItem {
  id: number;
  title: string;
  category: string;
  script: string;
  voice?: SinglePresenterVoice | string;
  presenterName?: string;
  imageUrl: string;
  audioUrl: string;
  link: string;
  publishedAt: string;
}

export interface BroadcastPlaylist {
  generatedAt: string;
  station: string;
  publisher: string;
  voice: PresenterVoice | string;
  items: PlaylistItem[];
}

export const BROADCAST_LIMITS = {
  hlsUrlMaxLength: 500,
  hlsUrlPattern: /^(|https:\/\/.+|http:\/\/.+)$/,
  tickerTextMaxLength: 500,
  presenterNameMinLength: 2,
  presenterNameMaxLength: 60,
  studioTaglineMaxLength: 140,
} as const;

export const DEFAULT_BROADCAST_SETTINGS: BroadcastSettings = {
  mode: 'ai_studio',
  hlsUrl: '',
  tickerText: '',
  presenterVoice: 'duo',
  presenterName: 'Gadis & Ronny Paslan',
  studioTagline: 'Siaran Berita Terkini Kepulauan Riau',
};

export interface PresenterProfile {
  id: SinglePresenterVoice;
  name: string;
  label: string;
  role: string;
  portraitUrl: string;
  fallbackPortraitUrl?: string;
  audioUrl?: string;
}

export const PRESENTER_PROFILES: Record<SinglePresenterVoice, PresenterProfile> = {
  'id-ID-GadisNeural': {
    id: 'id-ID-GadisNeural',
    name: 'Gadis',
    label: 'Gadis (Suara Wanita · id-ID-GadisNeural)',
    role: 'Presenter AI',
    portraitUrl: '/src/assets/images/presenter_gadis_1797150332924.webp',
    fallbackPortraitUrl: '/src/assets/images/presenter_gadis_1797150332924.webp',
  },
  'id-ID-ArdiNeural': {
    id: 'id-ID-ArdiNeural',
    name: 'Ardi',
    label: 'Ardi (Suara Pria · id-ID-ArdiNeural)',
    role: 'Presenter AI',
    portraitUrl: '/src/assets/images/presenter_ardi_1797150334516.webp',
    fallbackPortraitUrl: '/src/assets/images/presenter_ardi_1797150334516.webp',
  },
  'id-ID-RonnyPaslan': {
    id: 'id-ID-RonnyPaslan',
    name: 'Ronny Paslan',
    label: 'Ronny Paslan (Pimpinan Umum & Redaktur Eksekutif)',
    role: 'Anchor Utama · Pimpinan Redaksi',
    portraitUrl: '/src/assets/images/presenter_ardi_1797150334516.webp',
    fallbackPortraitUrl: '/src/assets/images/presenter_ardi_1797150334516.webp',
  },
  'ronny_paslan': {
    id: 'ronny_paslan',
    name: 'Ronny Paslan',
    label: 'Ronny Paslan (Pimpinan Umum & Redaktur Eksekutif)',
    role: 'Anchor Utama · Pimpinan Redaksi',
    portraitUrl: '/src/assets/images/presenter_ardi_1797150334516.webp',
    fallbackPortraitUrl: '/src/assets/images/presenter_ardi_1797150334516.webp',
  },
};

export function resolveActivePresenter(
  item: PlaylistItem | null | undefined,
  index: number,
  settingsVoice: PresenterVoice,
  settingsPresenterName?: string
): PresenterProfile & { displayName: string } {
  let voiceId: SinglePresenterVoice;

  if (item?.voice === 'id-ID-ArdiNeural' || item?.voice === 'id-ID-GadisNeural' || item?.voice === 'id-ID-RonnyPaslan') {
    voiceId = item.voice;
  } else if (settingsVoice === 'duo') {
    voiceId = index % 2 === 0 ? 'id-ID-GadisNeural' : 'id-ID-RonnyPaslan';
  } else {
    voiceId = settingsVoice as SinglePresenterVoice;
  }

  const profile = PRESENTER_PROFILES[voiceId] || PRESENTER_PROFILES['id-ID-RonnyPaslan'];
  const displayName =
    item?.presenterName?.trim() ||
    (settingsVoice !== 'duo' &&
    settingsPresenterName &&
    settingsPresenterName.trim() !== 'Gadis & Ardi' &&
    settingsPresenterName.trim() !== 'Gadis & Ronny Paslan'
      ? settingsPresenterName.trim()
      : profile.name);

  return {
    ...profile,
    displayName,
  };
}

export const STUDIO_FALLBACK_BACKDROPS = [
  '/src/assets/images/studio_backdrop_kepri_1797150333030.webp',
  '/src/assets/images/newsroom_desk_kepri_1797150333320.webp',
] as const;

export function resolvePresenterAudioUrl(
  item: PlaylistItem | null | undefined,
  _presenter?: { id: SinglePresenterVoice },
  _settingsVoice?: PresenterVoice
): string {
  if (!item) return '';
  return item.audioUrl || '';
}

