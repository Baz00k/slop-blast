import {
  ArrowDownToLine,
  Check,
  ChevronRight,
  Sparkles,
  Volume2,
  Zap,
} from "lucide-react";
import { useId } from "react";
import { isHapticsSupported, playSound, unlockAudio } from "../../audio";
import type { GameState } from "../../game/engine";
import { skins, type Appearance } from "../../skins";
import type { Settings, Theme } from "../../storage";
import { version } from "../../../package.json";
import { cn } from "@/lib/utils";
import { blockColor, blockMaterial } from "./block";
import SettingRow from "./SettingRow";

// Swatches preview every theme at once, so they use fixed colors, not tokens.
const themes: {
  id: Theme;
  name: string;
  caption: string;
  swatch: string;
  blocks: [string, string, string];
}[] = [
  {
    id: "classic",
    name: "Arcade",
    caption: "The original glow",
    swatch: "bg-blue-950",
    blocks: ["bg-teal-400", "bg-amber-400", "bg-indigo-400"],
  },
  {
    id: "bloom",
    name: "Bloom",
    caption: "A softer kind of focus",
    swatch: "bg-orange-100",
    blocks: ["bg-rose-300", "bg-olive-500", "bg-purple-300"],
  },
  {
    id: "mono",
    name: "Midnight",
    caption: "Cool, calm, collected",
    swatch: "bg-slate-900",
    blocks: ["bg-slate-400", "bg-sky-200", "bg-slate-500"],
  },
];

type SettingsPanelProps = {
  settings: Settings;
  onSettingsChange: (settings: Settings) => void;
  appearance: Appearance;
  onAppearanceChange: (appearance: Appearance) => void;
  rulesVersion: GameState["rulesVersion"];
  onInstall?: () => void;
};

export default function SettingsPanel({
  settings,
  onSettingsChange,
  appearance,
  onAppearanceChange,
  rulesVersion,
  onInstall,
}: SettingsPanelProps) {
  const hapticsSupported = isHapticsSupported();
  const installId = useId();

  return (
    <>
      {/* The sidebar offers installation wherever it is shown. */}
      {onInstall && (
        <button
          type="button"
          className="mb-6 hidden w-full items-center gap-3 rounded-lg border border-border bg-accent-soft p-4 text-left text-accent outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 compact:flex"
          aria-labelledby={`${installId}-label`}
          aria-describedby={`${installId}-description`}
          onClick={onInstall}
        >
          <ArrowDownToLine size={20} className="shrink-0" />
          <span className="min-w-0 flex-1">
            <strong
              id={`${installId}-label`}
              className="block text-sm text-foreground"
            >
              Install the app
            </strong>
            <small
              id={`${installId}-description`}
              className="mt-1 block text-xs/relaxed text-muted-foreground"
            >
              Full-screen and offline, one tap from your home screen.
            </small>
          </span>
          <ChevronRight size={18} className="shrink-0" />
        </button>
      )}
      <p className="mb-6 text-sm/relaxed text-muted-foreground">
        Same satisfying puzzle. Your kind of atmosphere.
      </p>
      <div className="my-5 grid grid-cols-3 gap-2 compact:gap-1.5">
        {themes.map((theme) => (
          <button
            type="button"
            className={cn(
              "relative min-w-0 rounded-lg border p-2 text-left compact:p-1.5",
              settings.theme === theme.id
                ? "border-accent bg-accent-soft"
                : "border-border bg-secondary",
            )}
            key={theme.id}
            aria-pressed={settings.theme === theme.id}
            onClick={() => onSettingsChange({ ...settings, theme: theme.id })}
          >
            <span
              className={cn(
                "flex h-11 items-center justify-center gap-1 rounded-md",
                theme.swatch,
              )}
            >
              {theme.blocks.map((block, index) => (
                <i
                  key={block}
                  className={cn(
                    "size-4 rounded-sm shadow-[inset_0_2px_0_#fff3]",
                    block,
                    index === 1 && "-mt-2.5",
                  )}
                />
              ))}
            </span>
            <strong className="mt-2.5 block text-xs">{theme.name}</strong>
            <small className="my-1 block text-xs/normal text-muted-foreground">
              {theme.caption}
            </small>
            {settings.theme === theme.id && (
              <Check
                size={16}
                className="absolute top-15 right-2 w-3 text-accent"
              />
            )}
          </button>
        ))}
      </div>
      <h3 className="setting-heading font-bold">Block skins</h3>
      <p className="my-5 text-xs/relaxed text-muted-foreground">
        Change your blocks any time, without changing your game.
      </p>
      <div className="skin-picker">
        {skins.map((skin) => (
          <button
            type="button"
            key={skin.id}
            className={`skin-option ${appearance.skin === skin.id ? "chosen" : ""}`}
            aria-pressed={appearance.skin === skin.id}
            onClick={() => onAppearanceChange({ ...appearance, skin: skin.id })}
          >
            <span data-skin={skin.id}>
              {[3, 2, 1].map((color) => (
                <i
                  key={color}
                  className={cn(blockMaterial, blockColor[color], "rounded-sm")}
                />
              ))}
            </span>
            <strong>{skin.name}</strong>
            {appearance.skin === skin.id && <Check size={12} />}
          </button>
        ))}
      </div>
      <SettingRow
        icon={<Sparkles size={19} />}
        label="Fresh look on a clean sweep"
        description="Cycle block skins when you clear the whole board"
        checked={appearance.autoSkins}
        onCheckedChange={(autoSkins) =>
          onAppearanceChange({ ...appearance, autoSkins })
        }
      />
      <SettingRow
        icon={<Volume2 size={19} />}
        label="Little sounds"
        description="Soft notes for satisfying moves"
        checked={settings.sound}
        onCheckedChange={(sound) => {
          if (sound) {
            void unlockAudio();
            void playSound(false, 1);
          }
          onSettingsChange({ ...settings, sound });
        }}
      />
      <SettingRow
        icon={<Zap size={19} />}
        label="Haptics"
        description={
          hapticsSupported
            ? "Vibration on this device"
            : "Unavailable in this browser"
        }
        checked={hapticsSupported && settings.haptics}
        disabled={!hapticsSupported}
        onCheckedChange={(haptics) =>
          onSettingsChange({ ...settings, haptics })
        }
      />
      <p className="my-5 text-xs/relaxed text-muted-foreground">
        Animations follow your device's reduced-motion preference.
      </p>
      <div className="version-label">
        Slop Blast {version} · Rules {rulesVersion}
      </div>
    </>
  );
}
