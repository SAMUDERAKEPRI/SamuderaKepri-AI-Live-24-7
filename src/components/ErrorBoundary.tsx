import { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    let readable = error.message || 'Terjadi gangguan teknis pada layar siaran.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string; path?: string };
      if (parsed.error) {
        readable = `${parsed.error}${parsed.path ? ` (${parsed.path})` : ''}`;
      }
    } catch {
      // Non-JSON error message
    }
    return { hasError: true, message: readable };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('SamuderaKepri ErrorBoundary:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen w-full bg-[#0B0F17] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full border border-white/10 bg-[#111827] rounded-lg p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <span className="font-display text-lg font-bold tracking-tight text-white">
                SamuderaKepri TV
              </span>
              <span className="text-xs font-mono text-amber-400">
                SIARAN TERGANGGU
              </span>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">
              Aplikasi mengalami kendala saat memuat konfigurasi siaran. Silakan muat ulang halaman untuk memulihkan tayangan.
            </p>
            <p className="text-xs font-mono text-slate-400 break-words bg-[#0B0F17] p-3 rounded border border-white/5">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm font-semibold rounded bg-[#F59E0B] text-[#0B0F17] hover:bg-amber-400 transition-colors cursor-pointer"
            >
              Muat Ulang Siaran
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
