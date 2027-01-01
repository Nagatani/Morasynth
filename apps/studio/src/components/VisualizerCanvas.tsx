import { useEffect, useRef } from 'react';
import type { Morasynth, Vowel, VowelFormantMap } from 'morasynth';
import { Card } from '../letforge';

interface VisualizerCanvasProps {
  tts: Morasynth;
  activeVowel: Vowel | null;
  formantShift: number;
  vowelFormants: VowelFormantMap;
  isActive: boolean;
}

const MAX_DISPLAY_HZ = 5000;

function readToken(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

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

      const bg = readToken('--tl-surface-sunken', '#f2f2f3');
      const border = readToken('--tl-border', '#e4e4e7');
      const muted = readToken('--tl-text-muted', '#5c5c66');
      const accent = readToken('--tl-accent', '#17171a');
      const info = readToken('--tl-info', '#0b63d6');
      const danger = readToken('--tl-danger', '#c92a32');
      const warning = readToken('--tl-warning', '#9a6200');
      const success = readToken('--tl-success', '#1a7f45');

      ctx.save();
      ctx.scale(dpr, dpr);

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);

      const midX = Math.floor(width * 0.44);
      const pad = 12;

      // Grid divider & center line
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(midX, 0);
      ctx.lineTo(midX, height);
      ctx.moveTo(0, height / 2);
      ctx.lineTo(midX, height / 2);
      ctx.stroke();

      const node = ensureAnalyser();

      // Left: Time-domain Oscilloscope
      ctx.fillStyle = muted;
      ctx.font = '10px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText('WAVEFORM', pad, 16);

      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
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

      // Right: Frequency Spectrum (0 - 5 kHz) + F1-F3 Markers
      const specLeft = midX + pad;
      const specWidth = width - specLeft - pad;
      const specBottom = height - 18;
      const specHeight = specBottom - 22;

      ctx.fillStyle = muted;
      ctx.fillText('SPECTRUM (0 – 5 kHz)', specLeft, 16);

      for (const hz of [1000, 2000, 3000, 4000]) {
        const tx = specLeft + (hz / MAX_DISPLAY_HZ) * specWidth;
        ctx.strokeStyle = border;
        ctx.beginPath();
        ctx.moveTo(tx, 22);
        ctx.lineTo(tx, specBottom);
        ctx.stroke();

        ctx.fillStyle = muted;
        ctx.fillText(`${hz / 1000}k`, tx - 8, height - 4);
      }

      if (node && freqData) {
        node.getByteFrequencyData(freqData);
        const nyquist = node.context.sampleRate / 2;
        const maxBin = Math.min(
          freqData.length - 1,
          Math.floor((MAX_DISPLAY_HZ / nyquist) * freqData.length)
        );

        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.14;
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
        ctx.globalAlpha = 1;

        ctx.strokeStyle = accent;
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

      // F1 - F3 Formant Markers
      const currentVowel = propsRef.current.activeVowel ?? 'a';
      const target = propsRef.current.vowelFormants[currentVowel];
      const shift = propsRef.current.formantShift;
      const markers = [
        { label: 'F1', hz: target.f1 * shift, color: danger },
        { label: 'F2', hz: target.f2 * shift, color: info },
        { label: 'F3', hz: target.f3 * shift, color: success || warning },
      ];

      for (const m of markers) {
        if (m.hz > MAX_DISPLAY_HZ) continue;
        const mx = specLeft + (m.hz / MAX_DISPLAY_HZ) * specWidth;
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(mx, 22);
        ctx.lineTo(mx, specBottom);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = m.color;
        ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
        ctx.fillText(`${m.label} ${Math.round(m.hz)}`, Math.min(mx + 3, width - 48), 32);
      }

      ctx.restore();
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [tts]);

  return (
    <Card size="sm" variant="outline">
      <canvas
        ref={canvasRef}
        className="studio-canvas"
        aria-label="リアルタイム音声波形および周波数スペクトラム"
      />
    </Card>
  );
}
