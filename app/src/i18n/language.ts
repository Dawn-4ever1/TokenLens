import { invoke, isTauri } from "@tauri-apps/api/core";
import { setLocale, type Locale } from "./locale";

export type Language = Locale | "system";
export const settingsKey = "tokenlens.settings.v1";
export const languageOf = (value: unknown): Language =>
  value === "system" || value === "en" ? value : "zh-CN";
type Reply = { choice: Language; locale: Locale; system: Locale };
let system: Locale = "zh-CN";
let initial: Language = "system";
export const initialLanguage = () => initial;

function storedChoice(): Language | null {
  try {
    const raw = localStorage.getItem(settingsKey);
    return raw === null ? null : languageOf(JSON.parse(raw)?.language);
  } catch { return null; }
}

function apply(choice: Language) {
  setLocale(choice === "system" ? system : choice);
}

export async function initializeLanguage(pet = false) {
  const saved = storedChoice();
  if (isTauri()) {
    if (pet) {
      const { listen } = await import("@tauri-apps/api/event");
      await listen<Reply>("ui-language-changed", ({ payload }) => setLocale(payload.locale));
    }
    const state = await invoke<Reply>("ui_language");
    system = state.system;
    initial = pet ? state.choice : saved ?? state.choice;
    if (!pet && initial !== state.choice) await invoke("set_ui_language", { choice: initial });
  } else {
    system = navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
    initial = saved ?? "system";
    if (pet) window.addEventListener("storage", event => {
      if (event.key === settingsKey || event.key === null) apply(storedChoice() ?? "system");
    });
  }
  apply(initial);
}

export async function changeLanguage(choice: Language) {
  if (isTauri()) {
    const reply = await invoke<Reply>("set_ui_language", { choice });
    system = reply.system;
  }
  apply(choice);
}
