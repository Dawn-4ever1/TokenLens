/** Each entry point imports only its own dictionaries (the pet window has a JS budget). */
export type Locale = "zh-CN" | "en";
let locale: Locale = "zh-CN";
const listeners = new Set<() => void>();
export const currentLocale = () => locale;
export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setLocale(next: Locale) {
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (locale === next) return;
  locale = next;
  for (const listener of listeners) listener();
}

/** Infer every message and its named parameters from Chinese alone. */
export function messages<T>(table: { "zh-CN": T } & Record<Locale, NoInfer<T>>) {
  return (): T => table[currentLocale()];
}

/** A locale supplies its own cardinal forms; Chinese only needs the mandatory other form. */
export function plural(count: number, forms: { other: string } & Partial<Record<Intl.LDMLPluralRule, string>>) {
  return forms[new Intl.PluralRules(currentLocale()).select(count)] ?? forms.other;
}
