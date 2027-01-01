// Share webfx's mcloud-lang preference, including the empty value for Auto.
import { i18n } from "../I18n/I18n";

export type Lang = "zh" | "en" | "ja";
export type LangPref = Lang | "system";

const STORAGE_KEY = "mcloud-lang";
let cached: Lang | null = null;

function detectSystemLanguage(): Lang {
  for (const tag of navigator.languages || [navigator.language]) {
    const code = tag.split("-")[0].toLowerCase();
    if (code === "zh" || code === "en" || code === "ja") return code;
  }
  return "en";
}

function storedPreference(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function computeLanguage(): Lang {
  const stored = storedPreference();
  if (!stored) return detectSystemLanguage();
  if (stored === "zh" || stored === "en" || stored === "ja") return stored;
  if (stored.startsWith("zh")) return "zh";
  if (stored.startsWith("ja")) return "ja";
  if (stored.startsWith("en")) return "en";
  return "zh";
}

/** Sync the legacy webfx i18n and the document language with the active UI language. */
export function syncLanguage(): void {
  const current = lang();
  try {
    i18n.curLang = current;
  } catch {}
  try {
    if (typeof document !== "undefined") {
      document.documentElement.lang = current;
      if (document.body) document.body.lang = current;
    }
  } catch {}
}

/** Active Motmot UI language ('zh' | 'en' | 'ja'). */
export function lang(): Lang {
  if (!cached) cached = computeLanguage();
  return cached;
}

// Older browsers and the project's TS DOM types predate Canvas lang.
// Call inside a saved paint state so the next label keeps its own language.
export function setCanvasLang(
  ctx: CanvasRenderingContext2D & { lang?: string },
  language: string,
) {
  if ("lang" in ctx) ctx.lang = language;
}

/** Pick one of the three localized strings for the active UI language. */
export function tr(zh: string, en: string, ja: string): string {
  const current = lang();
  return current === "en" ? en : current === "ja" ? ja : zh;
}

/** Current persisted option for the language selector. */
export function languagePreference(): LangPref {
  const stored = storedPreference();
  return stored ? lang() : "system";
}

/** Apply the preference immediately, including the legacy i18n dictionary. */
export function setLanguagePreference(pref: LangPref): void {
  try {
    if (pref === "system") localStorage.setItem(STORAGE_KEY, "");
    else localStorage.setItem(STORAGE_KEY, pref);
  } catch {}
  cached = computeLanguage();
  syncLanguage();
}

syncLanguage();
