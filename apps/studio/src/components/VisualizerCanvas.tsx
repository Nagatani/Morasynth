import { useEffect, useRef } from 'react';
import type { Morasynth, Vowel, VowelFormantMap } from 'morasynth';

interface VisualizerCanvasProps {
  tts: Morasynth;
  activeVowel: Vowel | null;
  formantShift: number;
  vowelFormants: VowelFormantMap;
  isActive: boolean;
}

const MAX_DISPLAY_HZ = 5000;

export function VisualizerCanvas({
  tts,
  activeVowel,
  formantShift,
  vowelFormants,
  isActive,
}: VisualizerCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ activeVowel, formantShift, vowelFormants, isActive });
  propsRef.current = { activeVowel, formantShift, vowelFormants, isActive };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let analyser: AnalyserNode | null = null;
    let timeData: Uint8Array<ArrayBuffer> | null = null;
    let freqData: Uint8Array<ArrayBuffer> | null = null;

    const ensureAnalyser = () => {
      if (analyser) return analyser;
      if (!propsRef.current.isActive) return null;
      try {
        analyser = tts.getAnalyserNode();
        timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        return analyser;
      } catch {
        return null;
      }
    };

    const draw = () => {
      rafId = requestAnimationFrame(draw);

      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Background
      ctx.fillStyle = '#090e1a';
      ctx.fillRect(0, 0, width, height);

      const midX = Math.floor(width * 0.44);
      const pad = 10;

      // Subtle grid lines
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(midX, 0);
      ctx.lineTo(midX, height);
      ctx.moveTo(0, height / 2);
      ctx.lineTo(midX, height / 2);
      ctx.stroke();

      const node = ensureAnalyser();

      // --- Left: Oscilloscope (Time Domain) ---
      ctx.fillStyle = '#64748b';
      ctx.font = '10px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText('WAVEFORM', pad, 14);

      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.75;
      ctx.beginPath();

      const waveWidth = midX - pad * 2;
      if (node && timeData) {
        node.getByteTimeDomainData(timeData);
        const len = timeData.length;
        for (let i = 0; i < len; i += 2) {
          const x = pad + (i / len) * waveWidth;
          const v = (timeData[i] - 128) / 128;
          const y = height / 2 + v * (height * 0.38);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      } else {
        ctx.moveTo(pad, height / 2);
        ctx.lineTo(pad + waveWidth, height / 2);
      }
      ctx.stroke();

      // --- Right: Frequency Spectrum (0 - 5 kHz) + F1-F3 Markers ---
      const specLeft = midX + pad;
      const specWidth = width - specLeft - pad;
      const specBottom = height - 18;
      const specHeight = specBottom - 20;

      ctx.fillStyle = '#64748b';
      ctx.fillText('SPECTRUM (0 - 5 kHz)', specLeft, 14);

      // Frequency tick labels
      for (const hz of [1000, 2000, 3000, 4000]) {
        const tx = specLeft + (hz / MAX_DISPLAY_HZ) * specWidth;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
        ctx.beginPath();
        ctx.moveTo(tx, 20);
        ctx.lineTo(tx, specBottom);
        ctx.stroke();

        ctx.fillStyle = '#475569';
        ctx.fillText(`${hz / 1000}k`, tx - 8, height - 4);
      }

      if (node && freqData) {
        node.getByteFrequencyData(freqData);
        const nyquist = node.context.sampleRate / 2;
        const maxBin = Math.min(
          freqData.length - 1,
          Math.floor((MAX_DISPLAY_HZ / nyquist) * freqData.length)
        );

        const grad = ctx.createLinearGradient(0, 20, 0, specBottom);
        grad.addColorStop(0, 'rgba(34, 211, 238, 0.85)');
        grad.addColorStop(0.6, 'rgba(59, 130, 246, 0.5)');
        grad.addColorStop(1, 'rgba(30, 58, 138, 0.15)');

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(specLeft, specBottom);
        for (let b = 0; b <= maxBin; b++) {
          const x = specLeft + (b / Math.max(1, maxBin)) * specWidth;
          const mag = freqData[b] / 255;
          const y = specBottom - mag * specHeight;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(specLeft + specWidth, specBottom);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let b = 0; b <= maxBin; b++) {
          const x = specLeft + (b / Math.max(1, maxBin)) * specWidth;
          const mag = freqData[b] / 255;
          const y = specBottom - mag * specHeight;
          if (b === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // F1 - F3 Formant Peak Markers
      const currentVowel = propsRef.current.activeVowel ?? 'a';
      const target = propsRef.current.vowelFormants[currentVowel];
      const shift = propsRef.current.formantShift;
      const markers = [
        { label: 'F1', hz: target.f1 * shift, color: '#f472b6' },
        { label: 'F2', hz: target.f2 * shift, color: '#fbbf24' },
        { label: 'F3', hz: target.f3 * shift, color: '#a78bfa' },
      ];

      for (const m of markers) {
        if (m.hz > MAX_DISPLAY_HZ) continue;
        const mx = specLeft + (m.hz / MAX_DISPLAY_HZ) * specWidth;
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(mx, 20);
        ctx.lineTo(mx, specBottom);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = m.color;
        ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
        ctx.fillText(`${m.label} ${Math.round(m.hz)}`, Math.min(mx + 3, width - 46), 30);
      }

      ctx.restore();
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [tts]);

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/90 overflow-hidden shadow-inner">
      <canvas
        ref={canvasRef}
        className="w-full h-36 block"
        aria-label="リアルタイム音声波形および周波数スペクトラム"
      />
    </div>
  );
}
