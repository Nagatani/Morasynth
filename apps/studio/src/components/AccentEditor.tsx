import { useState } from 'react';
import type { AccentPhrase, UtterancePlan } from 'morasynth';
import {
  Alert,
  Badge,
  Card,
  CheckIcon,
  EmptyState,
  Icon,
  IconButton,
  PauseIcon,
  PencilIcon,
  Switch,
  Text,
  TextInput,
  VolumeXIcon,
} from '../letforge';

interface AccentEditorProps {
  plan: UtterancePlan | null;
  activeMora: { phraseIndex: number; moraIndex: number } | null;
  onUpdatePlan: (updater: (plan: UtterancePlan) => UtterancePlan) => void;
}

export function AccentEditor({
  plan,
  activeMora,
  onUpdatePlan,
}: AccentEditorProps) {
  const [editingPhraseId, setEditingPhraseId] = useState<string | null>(null);
  const [draftReading, setDraftReading] = useState('');

  if (!plan || plan.accentPhrases.length === 0) {
    return (
      <Card title="読み・アクセントエディタ" headingLevel={2}>
        <EmptyState
          size="sm"
          title="解析対象のテキストがありません"
          description="上の入力欄に日本語テキストを入力すると、アクセント句とモーラ列が表示されます。"
        />
      </Card>
    );
  }

  const updatePhrase = (phraseIdx: number, updater: (p: AccentPhrase) => AccentPhrase) => {
    onUpdatePlan((prev) => ({
      ...prev,
      accentPhrases: prev.accentPhrases.map((p, idx) => (idx === phraseIdx ? updater(p) : p)),
    }));
  };

  const handleSetAccent = (phraseIdx: number, clickedMoraPos: number, currentAccent: number) => {
    const nextAccent = currentAccent === clickedMoraPos ? 0 : clickedMoraPos;
    updatePhrase(phraseIdx, (p) => ({ ...p, accent: nextAccent }));
  };

  const handleToggleDevoice = (phraseIdx: number, moraIdx: number) => {
    updatePhrase(phraseIdx, (p) => ({
      ...p,
      moras: p.moras.map((m, i) => (i === moraIdx ? { ...m, devoiced: !m.devoiced } : m)),
    }));
  };

  const handleTogglePause = (phraseIdx: number) => {
    updatePhrase(phraseIdx, (p) => ({ ...p, pauseAfter: !p.pauseAfter }));
  };

  const handleToggleQuestion = (checked: boolean) => {
    onUpdatePlan((prev) => {
      const lastIdx = prev.accentPhrases.length - 1;
      return {
        ...prev,
        isInterrogative: checked,
        accentPhrases: prev.accentPhrases.map((p, i) =>
          i === lastIdx ? { ...p, isInterrogative: checked } : p
        ),
      };
    });
  };

  const commitReadingEdit = (phraseIdx: number) => {
    const cleaned = draftReading.trim();
    if (cleaned) {
      updatePhrase(phraseIdx, (p) => ({ ...p, reading: cleaned }));
    }
    setEditingPhraseId(null);
  };

  return (
    <Card
      title="読み・アクセントエディタ"
      description="H/Lバーをクリックでアクセント核（0型〜N型）を変更・下段アイコンで母音無声化を切替"
      action={
        <Switch
          size="sm"
          label="疑問調（文末上昇）"
          checked={plan.isInterrogative}
          onCheckedChange={handleToggleQuestion}
        />
      }
      headingLevel={2}
    >
      <div className="studio-stack">
        {plan.warnings.length > 0 && (
          <Alert variant="warning" title="解析メモ">
            {plan.warnings.map((w, idx) => (
              <div key={idx}>{w.message}</div>
            ))}
          </Alert>
        )}

        <div className="studio-phrase-list">
          {plan.accentPhrases.map((phrase, pIdx) => {
            const isEditing = editingPhraseId === phrase.id;
            const isLast = pIdx === plan.accentPhrases.length - 1;

            return (
              <div key={phrase.id} className="studio-phrase-wrap">
                <div className="studio-phrase-card">
                  <div className="studio-phrase-head">
                    <div className="studio-row">
                      <Text as="span" size="xs" weight="bold">
                        {phrase.surface}
                      </Text>
                      <Badge size="sm" variant={phrase.accent === 0 ? 'neutral' : 'accent'}>
                        {phrase.accent === 0 ? '平板 0' : `${phrase.accent}型`}
                      </Badge>
                    </div>

                    {isEditing ? (
                      <div className="studio-row">
                        <TextInput
                          size="sm"
                          value={draftReading}
                          onValueChange={setDraftReading}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitReadingEdit(pIdx);
                            if (e.key === 'Escape') setEditingPhraseId(null);
                          }}
                          aria-label="カタカナ読み編集"
                          style={{ width: '7.5rem' }}
                          autoFocus
                        />
                        <IconButton
                          size="sm"
                          variant="primary"
                          label="読みを確定"
                          icon={<Icon of={CheckIcon} />}
                          onClick={() => commitReadingEdit(pIdx)}
                        />
                      </div>
                    ) : (
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label={`読みを編集 (${phrase.reading})`}
                        icon={<Icon of={PencilIcon} />}
                        onClick={() => {
                          setEditingPhraseId(phrase.id);
                          setDraftReading(phrase.reading);
                        }}
                      />
                    )}
                  </div>

                  <div className="studio-mora-row">
                    {phrase.moras.map((mora, mIdx) => {
                      const pos = mIdx + 1;
                      const isNucleus = phrase.accent === pos;
                      const isSpeaking =
                        activeMora?.phraseIndex === pIdx && activeMora?.moraIndex === mIdx;

                      return (
                        <div
                          key={mIdx}
                          className="studio-mora-col"
                          data-active={isSpeaking}
                        >
                          <button
                            type="button"
                            className="studio-pitch-btn"
                            onClick={() => handleSetAccent(pIdx, pos, phrase.accent)}
                            title={`${mora.text}: クリックでアクセント核を${isNucleus ? '0型（平板）' : `${pos}型`}に変更 (${mora.f0Hz}Hz)`}
                          >
                            <span
                              className="studio-pitch-bar"
                              data-state={
                                mora.pitchHigh
                                  ? isNucleus
                                    ? 'nucleus'
                                    : 'high'
                                  : undefined
                              }
                            />
                            <span>{isNucleus ? '↘' : mora.pitchHigh ? 'H' : 'L'}</span>
                            <span
                              className="studio-pitch-bar"
                              data-state={
                                !mora.pitchHigh
                                  ? isNucleus
                                    ? 'nucleus'
                                    : 'low'
                                  : undefined
                              }
                            />
                          </button>

                          <Text
                            as="span"
                            size="sm"
                            weight={isSpeaking ? 'bold' : 'medium'}
                            tone={mora.devoiced ? 'muted' : 'default'}
                            decoration={mora.devoiced ? 'strike' : 'none'}
                          >
                            {mora.text}
                          </Text>

                          <button
                            type="button"
                            className="studio-devoice-btn"
                            data-active={mora.devoiced}
                            aria-pressed={mora.devoiced}
                            onClick={() => handleToggleDevoice(pIdx, mIdx)}
                            title={`母音無声化: ${mora.devoiced ? 'ON（ささやき）' : 'OFF'}`}
                          >
                            <Icon of={VolumeXIcon} size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {!isLast && (
                  <IconButton
                    size="sm"
                    variant={phrase.pauseAfter ? 'secondary' : 'ghost'}
                    label={phrase.pauseAfter ? '句間ポーズ: ON' : '句間ポーズ: OFF'}
                    aria-pressed={phrase.pauseAfter}
                    icon={<Icon of={PauseIcon} />}
                    onClick={() => handleTogglePause(pIdx)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </Card>
  );
}
