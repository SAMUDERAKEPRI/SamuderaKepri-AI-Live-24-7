export type BroadcastMode = 'ai_studio' | 'hls';

export type PresenterVoice = 'id-ID-GadisNeural' | 'id-ID-ArdiNeural';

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
  presenterVoice: 'id-ID-GadisNeural',
  presenterName: 'Gadis',
  studioTagline: 'Siaran Berita Terkini Kepulauan Riau',
};

export interface PresenterProfile {
  id: PresenterVoice;
  name: string;
  label: string;
  role: string;
  portraitUrl: string;
}

export const PRESENTER_PROFILES: Record<PresenterVoice, PresenterProfile> = {
  'id-ID-GadisNeural': {
    id: 'id-ID-GadisNeural',
    name: 'Gadis',
    label: 'Gadis (Suara Wanita · id-ID-GadisNeural)',
    role: 'Presenter AI Utama',
    portraitUrl: '/src/assets/images/presenter_gadis_1797150332924.jpg',
  },
  'id-ID-ArdiNeural': {
    id: 'id-ID-ArdiNeural',
    name: 'Ardi',
    label: 'Ardi (Suara Pria · id-ID-ArdiNeural)',
    role: 'Presenter AI Utama',
    portraitUrl: '/src/assets/images/presenter_ardi_1797150334516.jpg',
  },
};

export const STUDIO_FALLBACK_BACKDROPS = [
  '/src/assets/images/studio_backdrop_kepri_1797150333030.jpg',
  '/src/assets/images/newsroom_desk_kepri_1797150333320.jpg',
] as const;
