import { useId, type CSSProperties } from 'react';

interface SynthSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  formatValue?: (val: number) => string;
  onChange: (value: number) => void;
  defaultValue?: number;
}

export function SynthSlider({
  label,
  value,
  min,
  max,
  step,
  unit = '',
  formatValue,
  onChange,
  defaultValue,
}: SynthSliderProps) {
  const id = useId();
  const display = formatValue ? formatValue(value) : `${value}${unit}`;

  const sliderStyle = {
    '--control-value': value,
    '--attr-min': min,
    '--attr-max': max,
  } as CSSProperties;

  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between text-xs">
        <label htmlFor={id} className="text-slate-300 font-medium select-none">
          {label}
        </label>
        <span className="font-mono text-cyan-300 tabular-nums">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        className="synth-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        style={sliderStyle}
        aria-valuetext={display}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onDoubleClick={() => {
          if (defaultValue !== undefined) {
            onChange(defaultValue);
          }
        }}
        title={defaultValue !== undefined ? 'ダブルクリックで初期値に戻す' : undefined}
      />
    </div>
  );
}
