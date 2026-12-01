export const DEFAULT_LOCALE = 'en-US'

export const DISPLAY_LANGUAGES = [
  { value: DEFAULT_LOCALE, label: 'English (US)' },
  { value: 'es-US', label: 'Español (EE. UU.)' },
] as const

export type Locale = (typeof DISPLAY_LANGUAGES)[number]['value']

export function isLocale(value: string): value is Locale {
  return DISPLAY_LANGUAGES.some(language => language.value === value)
}
