import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Radio, RefreshCw } from 'lucide-react';

interface HlsVideoPlayerProps {
  src: string;
  isMuted: boolean;
}

export function HlsVideoPlayer({ src, isMuted }: HlsVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [status, setStatus] = useState<'loading' | 'playing' | 'error'>('loading');
  const [errorDetail, setErrorDetail] = useState<string>('');
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    setStatus('loading');
    setErrorDetail('');

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
      });
      hlsRef.current = hls;

      hls.loadSource(src);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.muted = isMuted;
        video
          .play()
          .then(() => setStatus('playing'))
          .catch(() => {
            video.muted = true;
            video
              .play()
              .then(() => setStatus('playing'))
              .catch(() => setStatus('error'));
          });
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          setErrorDetail('Koneksi stream HLS terputus. Mencoba menyambung kembali...');
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setStatus('error');
          setErrorDetail('Stream .m3u8 tidak dapat diputar saat ini.');
          hls.destroy();
        }
      });

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src;
      video.muted = isMuted;
      const handleLoaded = () => {
        video
          .play()
          .then(() => setStatus('playing'))
          .catch(() => setStatus('error'));
      };
      const handleError = () => {
        setStatus('error');
        setErrorDetail('Stream HLS gagal dimuat oleh pemutar native.');
      };
      video.addEventListener('loadedmetadata', handleLoaded);
      video.addEventListener('error', handleError);
      return () => {
        video.removeEventListener('loadedmetadata', handleLoaded);
        video.removeEventListener('error', handleError);
      };
    }

    setStatus('error');
    setErrorDetail('Browser ini tidak mendukung pemutaran HLS.');
  }, [src, retryCount]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = isMuted;
    if (!isMuted && video.paused) {
      video.play().catch(() => {
        // Browser may require direct click on unmute control
      });
    }
  }, [isMuted]);

  return (
    <div className="relative w-full h-full bg-[#0B0F17] flex items-center justify-center overflow-hidden">
      <video
        ref={videoRef}
        className="w-full h-full object-cover"
        playsInline
        autoPlay
        muted={isMuted}
      />

      {status === 'loading' && (
        <div className="absolute inset-0 bg-[#0B0F17]/80 flex flex-col items-center justify-center gap-3 text-center px-6">
          <Radio className="w-8 h-8 text-[#F59E0B]" />
          <p className="text-sm font-medium text-slate-200">
            Menghubungkan ke siaran HLS SamuderaKepri TV...
          </p>
        </div>
      )}

      {status === 'error' && (
        <div className="absolute inset-0 bg-[#0B0F17]/90 flex flex-col items-center justify-center gap-4 text-center px-6">
          <p className="font-display text-lg font-bold text-white">
            Siaran Eksternal Sedang Offline
          </p>
          <p className="text-sm text-slate-300 max-w-md">
            {errorDetail || 'Pastikan URL .m3u8 aktif dan mendukung CORS HTTPS.'}
          </p>
          <button
            type="button"
            onClick={() => setRetryCount((c) => c + 1)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Coba Sambung Ulang</span>
          </button>
        </div>
      )}
    </div>
  );
}
