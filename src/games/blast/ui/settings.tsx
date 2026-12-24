import { Check, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import SettingRow from "../../../shell/SettingRow";
import { appearance as preference } from "./appearance";
import { blockColor, blockMaterial } from "./block";
import { skins, type Appearance } from "./skins";

export function Settings() {
  const appearance = preference.useValue();
  const onAppearanceChange = (next: Appearance) => preference.set(next);
  return (
    <>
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
    </>
  );
}
