import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Icon,
  PlayIcon,
  Select,
  StopIcon,
  Text,
  Volume2Icon,
} from '../letforge';

interface WebSpeechCompareProps {
  text: string;
  speed: number;
  volume: number;
  isMorasynthPlaying: boolean;
  onPlayMorasynth: () => Promise<void>;
  onStopMorasynth: () => void;
  stopSignal: number;
}

export function WebSpeechCompare({
  text,
  speed,
  volume,
  isMorasynthPlaying,
  onPlayMorasynth,
  onStopMorasynth,
  stopSignal,
}: WebSpeechCompareProps) {
  const supported =
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined';

  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoiceURI, setSelectedVoiceURI] = useState<string>('');
  const [isWebSpeechPlaying, setIsWebSpeechPlaying] = useState(false);
  const [comparePhase, setComparePhase] = useState<'idle' | 'morasynth' | 'webspeech'>('idle');
  const compareCancelledRef = useRef(false);

  useEffect(() => {
    if (!supported) return;

    const loadVoices = () => {
      const all = window.speechSynthesis.getVoices();
      const jaVoices = all.filter((v) => v.lang.toLowerCase().startsWith('ja'));
      const list = jaVoices.length > 0 ? jaVoices : all;
      setVoices(list);
      setSelectedVoiceURI((prev) => {
        if (prev && list.some((v) => v.voiceURI === prev)) return prev;
        return list[0]?.voiceURI ?? '';
      });
    };

    loadVoices();
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
      window.speechSynthesis.cancel();
    };
  }, [supported]);

  // Cancel Web Speech when external stop/play is triggered
  useEffect(() => {
    if (stopSignal === 0) return;
    compareCancelledRef.current = true;
    if (supported) {
      window.speechSynthesis.cancel();
    }
    setIsWebSpeechPlaying(false);
    setComparePhase('idle');
  }, [stopSignal, supported]);

  const voiceOptions = useMemo(
    () =>
      voices.map((v) => ({
        value: v.voiceURI,
        label: v.name,
        description: `${v.lang}${v.localService ? ' / ローカル' : ' / オンライン'}`,
      })),
    [voices]
  );

  const speakWebSpeech = (): Promise<void> => {
    return new Promise((resolve) => {
      if (!supported || !text.trim()) {
        resolve();
        return;
      }
      window.speechSynthesis.cancel();
      const uttr = new SpeechSynthesisUtterance(text);
      uttr.lang = 'ja-JP';
      uttr.rate = Math.max(0.5, Math.min(2.0, speed));
      uttr.volume = Math.max(0, Math.min(1, volume));

      const chosen = voices.find((v) => v.voiceURI === selectedVoiceURI);
      if (chosen) {
        uttr.voice = chosen;
      }

      uttr.onstart = () => setIsWebSpeechPlaying(true);
      uttr.onend = () => {
        setIsWebSpeechPlaying(false);
        resolve();
      };
      uttr.onerror = () => {
        setIsWebSpeechPlaying(false);
        resolve();
      };

      window.speechSynthesis.speak(uttr);
    });
  };

  const handlePlayWebSpeechOnly = async () => {
    if (!text.trim()) return;
    compareCancelledRef.current = false;
    onStopMorasynth();
    setComparePhase('webspeech');
    await speakWebSpeech();
    if (!compareCancelledRef.current) {
      setComparePhase('idle');
    }
  };

  const handleSequentialCompare = async () => {
    if (!text.trim()) return;
    compareCancelledRef.current = false;
    if (supported) window.speechSynthesis.cancel();
    setIsWebSpeechPlaying(false);

    setComparePhase('morasynth');
    await onPlayMorasynth();
    if (compareCancelledRef.current) return;

    await new Promise((r) => setTimeout(r, 350));
    if (compareCancelledRef.current) return;

    setComparePhase('webspeech');
    await speakWebSpeech();
    if (!compareCancelledRef.current) {
      setComparePhase('idle');
    }
  };

  const handleStopAll = () => {
    compareCancelledRef.current = true;
    onStopMorasynth();
    if (supported) {
      window.speechSynthesis.cancel();
    }
    setIsWebSpeechPlaying(false);
    setComparePhase('idle');
  };

  const isBusy = isMorasynthPlaying || isWebSpeechPlaying || comparePhase !== 'idle';

  return (
    <Card
      title={
        <span className="studio-row">
          <Icon of={Volume2Icon} />
          <span>Web Speech API（ブラウザ標準TTS）との聴き比べ</span>
        </span>
      }
      description="OS / ブラウザ内蔵の speechSynthesis と Morasynth（純粋 Web Audio フォルマント合成）を同じテキスト・話速で比較できます"
      action={
        comparePhase === 'morasynth' ? (
          <Badge variant="accent" dot>
            Morasynth 再生中
          </Badge>
        ) : comparePhase === 'webspeech' || isWebSpeechPlaying ? (
          <Badge variant="info" dot>
            Web Speech API 再生中
          </Badge>
        ) : (
          <Badge variant="neutral">比較用（Studio限定）</Badge>
        )
      }
      headingLevel={2}
    >
      {!supported ? (
        <Alert variant="warning" title="Web Speech API 非対応">
          このブラウザでは `window.speechSynthesis` が利用できないため比較再生できません。
        </Alert>
      ) : (
        <div className="studio-stack">
          <Select
            label="ブラウザ標準音声（Web Speech API）"
            size="sm"
            options={voiceOptions}
            value={selectedVoiceURI}
            onValueChange={setSelectedVoiceURI}
            placeholder={
              voiceOptions.length === 0 ? '利用可能な日本語音声が見つかりません' : '音声を選択'
            }
            disabled={voiceOptions.length === 0}
          />

          <div className="studio-row">
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Icon of={PlayIcon} />}
              disabled={!text.trim()}
              onClick={handleSequentialCompare}
            >
              連続比較（Morasynth → Web Speech）
            </Button>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<Icon of={PlayIcon} />}
              disabled={!text.trim()}
              onClick={handlePlayWebSpeechOnly}
            >
              Web Speech API のみ再生
            </Button>
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Icon of={StopIcon} />}
              disabled={!isBusy}
              onClick={handleStopAll}
            >
              停止
            </Button>
          </div>

          <Text size="xs" tone="muted">
            ※ Web Speech API は比較用として Studio 側でのみ呼び出しています（`morasynth` ライブラリ本体は一切使用しません）。Web Speech API ではアクセント核編集・母音無声化・フォルマント調整・波形可視化・WAV書き出しは行えません。
          </Text>
        </div>
      )}
    </Card>
  );
}
