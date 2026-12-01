import { useCallback, useEffect, useRef, useState } from "react";
import { app, isTauri } from "./api";
import type { PetSettings, PetSettingsPatch } from "./types";

/**
 * Pet settings shared by the 「宠物」 page and the Settings shortcut.
 *
 * The tray and the pet's own right-click menu change settings too; Rust
 * broadcasts every change as `pet://settings`. We subscribe before the first
 * read and drop any reply that started before a newer value arrived, so a slow
 * read can never put back a value the user has just changed elsewhere.
 */
export function usePetSettings(): {
  settings: PetSettings | null;
  apply: (patch: PetSettingsPatch) => Promise<PetSettings>;
  reload: () => Promise<void>;
  accept: (settings: PetSettings) => void;
} {
  const [settings, setSettings] = useState<PetSettings | null>(null);
  // Bumped by every value we accept; a read only lands if nothing newer came in.
  const version = useRef(0);

  const accept = useCallback((next: PetSettings) => {
    version.current += 1;
    setSettings(next);
  }, []);

  const reload = useCallback(async () => {
    const started = version.current;
    const next = await app.petSettings();
    if (version.current === started) accept(next);
  }, [accept]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const subscribed = isTauri()
      ? import("@tauri-apps/api/event")
          .then(({ listen }) =>
            listen<PetSettings>("pet://settings", (event) => {
              if (active) accept(event.payload);
            }),
          )
          .then((stop) => {
            if (!active) stop();
            else unlisten = stop;
          })
          .catch(() => undefined)
      : Promise.resolve();
    void subscribed.then(() => (active ? reload() : undefined)).catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, [accept, reload]);

  const apply = useCallback(
    async (patch: PetSettingsPatch) => {
      const next = await app.setPetSettings(patch);
      accept(next);
      return next;
    },
    [accept],
  );

  return { settings, apply, reload, accept };
}
