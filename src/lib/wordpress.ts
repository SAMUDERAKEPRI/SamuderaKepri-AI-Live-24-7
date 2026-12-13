import { BroadcastPlaylist, PlaylistItem, STUDIO_FALLBACK_BACKDROPS } from '../types/broadcast';

const WP_POSTS_ENDPOINT =
  'https://www.samuderakepri.co.id/wp-json/wp/v2/posts?_embed&per_page=8';

interface WpPostRaw {
  id: number;
  date?: string;
  date_gmt?: string;
  link?: string;
  title?: { rendered?: string };
  excerpt?: { rendered?: string };
  _embedded?: {
    'wp:featuredmedia'?: Array<{
      source_url?: string;
      media_details?: {
        sizes?: Record<string, { source_url?: string }>;
      };
    }>;
    'wp:term'?: Array<Array<{ name?: string }>>;
  };
}

function decodeAndStripHtml(raw: string): string {
  if (!raw) return '';
  if (typeof window !== 'undefined' && typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
  }
  return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function loadStaticPlaylist(): Promise<BroadcastPlaylist | null> {
  try {
    const res = await fetch(`/broadcast/playlist.json?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as BroadcastPlaylist;
    if (!data || !Array.isArray(data.items) || data.items.length === 0) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function fetchLiveWordPressQueue(): Promise<PlaylistItem[] | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(WP_POSTS_ENDPOINT, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const posts = (await res.json()) as WpPostRaw[];
    if (!Array.isArray(posts) || posts.length === 0) return null;

    return posts.slice(0, 8).map((post, idx) => {
      const title = decodeAndStripHtml(post.title?.rendered || 'Berita Terkini SamuderaKepri');
      const excerpt = decodeAndStripHtml(post.excerpt?.rendered || '');
      const category =
        decodeAndStripHtml(post._embedded?.['wp:term']?.[0]?.[0]?.name || '') ||
        'Berita Kepri';
      const media = post._embedded?.['wp:featuredmedia']?.[0];
      const imageUrl =
        media?.media_details?.sizes?.large?.source_url ||
        media?.media_details?.sizes?.medium_large?.source_url ||
        media?.source_url ||
        STUDIO_FALLBACK_BACKDROPS[idx % STUDIO_FALLBACK_BACKDROPS.length];

      const cleanExcerpt =
        excerpt.length > 360 ? `${excerpt.slice(0, 357).trim()}...` : excerpt;
      const script = `Pemirsa SamuderaKepri TV, informasi dari kanal ${category}. ${title}. ${cleanExcerpt} Simak selengkapnya di samuderakepri.co.id.`;

      return {
        id: Number(post.id),
        title,
        category,
        script,
        imageUrl,
        audioUrl: '',
        link: post.link || 'https://www.samuderakepri.co.id',
        publishedAt: post.date_gmt || post.date || new Date().toISOString(),
      };
    });
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
