import { useId, type ReactNode } from "react";
import { Switch } from "@/components/ui/switch";

type SettingRowProps = {
  icon: ReactNode;
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
};

export default function SettingRow({
  icon,
  label,
  description,
  checked,
  disabled = false,
  onCheckedChange,
}: SettingRowProps) {
  const id = useId();

  return (
    <label
      htmlFor={id}
      className="relative flex min-h-16 cursor-pointer items-center justify-between gap-3 border-0 border-t border-solid border-border py-[18px]"
    >
      <span className="flex min-w-0 items-center gap-3 text-accent">
        {icon}
        <span className="flex flex-col gap-1.5">
          <strong className="text-[13px] text-foreground">{label}</strong>
          <small
            id={`${id}-description`}
            className="text-[11px] leading-normal text-muted-foreground"
          >
            {description}
          </small>
        </span>
      </span>
      <Switch
        id={id}
        aria-label={label}
        aria-describedby={`${id}-description`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </label>
  );
}
