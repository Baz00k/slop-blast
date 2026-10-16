import {
  ArrowDownToLine,
  Check,
  CircleHelp,
  Sparkles,
  Volume2,
  Zap,
} from "lucide-react";
import { Button } from "../ui/button";
import { isHapticsSupported, playSound, unlockAudio } from "../../audio";
import type { GameState } from "../../game/engine";
import { skins, type Appearance } from "../../skins";
import type { Settings, Theme } from "../../storage";
import { version } from "../../../package.json";
import SettingRow from "./SettingRow";

const themes: { id: Theme; name: string; caption: string }[] = [
  { id: "classic", name: "Arcade", caption: "The original glow" },
  { id: "bloom", name: "Bloom", caption: "A softer kind of focus" },
  { id: "mono", name: "Midnight", caption: "Cool, calm, collected" },
];

type SettingsPanelProps = {
  settings: Settings;
  onSettingsChange: (settings: Settings) => void;
  appearance: Appearance;
  onAppearanceChange: (appearance: Appearance) => void;
  rulesVersion: GameState["rulesVersion"];
  onHelp: () => void;
  onInstall?: () => void;
};

export default function SettingsPanel({
  settings,
  onSettingsChange,
  appearance,
  onAppearanceChange,
  rulesVersion,
  onHelp,
  onInstall,
}: SettingsPanelProps) {
  const hapticsSupported = isHapticsSupported();

  return (
    <>
      <Button variant="link" size="lg" onClick={onHelp}>
        <CircleHelp size={17} /> How to play
      </Button>
      <p className="modal-intro">
        Same satisfying puzzle. Your kind of atmosphere.
      </p>
      <div className="theme-picker">
        {themes.map((theme) => (
          <button
            type="button"
            className={`theme-option ${settings.theme === theme.id ? "chosen" : ""}`}
            key={theme.id}
            aria-pressed={settings.theme === theme.id}
            onClick={() => onSettingsChange({ ...settings, theme: theme.id })}
          >
            <span className={`theme-swatch swatch-${theme.id}`}>
              <i />
              <i />
              <i />
            </span>
            <strong>{theme.name}</strong>
            <small>{theme.caption}</small>
            {settings.theme === theme.id && <Check size={16} />}
          </button>
        ))}
      </div>
      <h3 className="setting-heading font-bold">Block skins</h3>
      <p className="fine-print">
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
              <i className="block color-3" />
              <i className="block color-2" />
              <i className="block color-1" />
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
      <p className="fine-print">
        Animations follow your device's reduced-motion preference. Games save
        automatically. Sign in to keep progress across devices.
      </p>
      <div className="version-label">
        Slop Blast {version} · Rules {rulesVersion}
      </div>
      {onInstall && (
        <Button
          variant="secondary"
          size="lg"
          className="mt-2.5 w-full"
          onClick={onInstall}
        >
          <ArrowDownToLine size={17} /> Install the app
        </Button>
      )}
    </>
  );
}
