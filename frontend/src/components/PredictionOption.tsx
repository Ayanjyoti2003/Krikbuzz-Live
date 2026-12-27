import type { AllowedBucket } from "@/types/predictions";

interface PredictionOptionProps {
  value: AllowedBucket;
  label: string;
  hint: string;
  selected: boolean;
  disabled?: boolean;
  onSelect: (bucket: AllowedBucket) => void;
}

export function PredictionOption({
  value,
  label,
  hint,
  selected,
  disabled = false,
  onSelect,
}: PredictionOptionProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onSelect(value)}
      aria-pressed={selected}
      className={`flex flex-col items-center justify-center rounded-xl border px-2 py-3 text-center transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-55 ${
        selected
          ? "border-blue-500 bg-blue-500/20 text-white ring-1 ring-blue-500/40"
          : "border-[#2a3648] bg-[#1b2330] text-[#d5deea] hover:border-[#3e506b] hover:bg-[#212b3b]"
      }`}
    >
      <span className="font-mono text-sm font-bold tabular-nums">{label}</span>
      <span className="mt-0.5 text-[10px] font-medium text-[#8b98a9]">
        {hint}
      </span>
    </button>
  );
}
