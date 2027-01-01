import { useState } from 'react';
import type { Vowel } from 'morasynth';
import { Card, Icon, Switch, Text, Volume2Icon } from '../letforge';

interface VowelPadProps {
  activeVowel: Vowel | null;
  onStartVowel: (vowel: Vowel) => void;
  onStopVowel: () => void;
}

const VOWEL_BUTTONS: Array<{ vowel: Vowel; kana: string; romaji: string }> = [
  { vowel: 'a', kana: 'あ', romaji: '/a/' },
  { vowel: 'i', kana: 'い', romaji: '/i/' },
  { vowel: 'u', kana: 'う', romaji: '/u/' },
  { vowel: 'e', kana: 'え', romaji: '/e/' },
  { vowel: 'o', kana: 'お', romaji: '/o/' },
];

export function VowelPad({
  activeVowel,
  onStartVowel,
  onStopVowel,
}: VowelPadProps) {
  const [holdMode, setHoldMode] = useState(false);

  const handlePress = (vowel: Vowel) => {
    if (holdMode && activeVowel === vowel) {
      onStopVowel();
    } else {
      onStartVowel(vowel);
    }
  };

  const handleRelease = () => {
    if (!holdMode) {
      onStopVowel();
    }
  };

  return (
    <Card
      title={
        <span className="studio-row">
          <Icon of={Volume2Icon} />
          <span>母音テスト発声パッド</span>
        </span>
      }
      description="押している間（またはホールド中）スライダーでリアルタイム調音"
      action={
        <Switch
          size="sm"
          label="ホールド"
          checked={holdMode}
          onCheckedChange={(checked) => {
            setHoldMode(checked);
            if (!checked && activeVowel) onStopVowel();
          }}
        />
      }
      headingLevel={2}
      size="md"
    >
      <div className="studio-pad-grid">
        {VOWEL_BUTTONS.map(({ vowel, kana, romaji }) => {
          const isPressed = activeVowel === vowel;
          return (
            <button
              key={vowel}
              type="button"
              className="studio-pad-btn"
              data-pressed={isPressed}
              aria-pressed={isPressed}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                handlePress(vowel);
              }}
              onPointerUp={handleRelease}
              onPointerCancel={handleRelease}
              onKeyDown={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                  e.preventDefault();
                  handlePress(vowel);
                }
              }}
              onKeyUp={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  handleRelease();
                }
              }}
            >
              <Text as="span" size="xl" weight="bold">
                {kana}
              </Text>
              <Text as="span" size="xs" font="mono" tone={isPressed ? undefined : 'muted'}>
                {romaji}
              </Text>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
