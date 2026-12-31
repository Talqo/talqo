import cs from "@/locales/cs.json"
import en from "@/locales/en.json"
import { init, use as registerPlugin } from "i18next"
import LanguageDetector from "i18next-browser-languagedetector"
import { initReactI18next } from "react-i18next"

import { dashboardLanguages } from "./languages"
import { LANGUAGE_STORAGE_KEY } from "./use-language"

registerPlugin(LanguageDetector)
registerPlugin(initReactI18next)
void init({
	supportedLngs: Object.keys(dashboardLanguages),
	fallbackLng: "en",
	detection: {
		order: ["localStorage", "navigator"],
		lookupLocalStorage: LANGUAGE_STORAGE_KEY,
		caches: [],
		convertDetectedLanguage: (language: string) => language.toLowerCase().replace(/[-_].*$/, ""),
	},
	resources: {
		en: { translation: en },
		cs: { translation: cs },
	},
	interpolation: { escapeValue: false },
	react: { useSuspense: false },
})
