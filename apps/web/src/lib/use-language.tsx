import { changeLanguage } from "i18next"
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { getI18n } from "react-i18next"

import { type DashboardLanguage, isDashboardLanguage } from "./languages"

export const LANGUAGE_STORAGE_KEY = "talqo-language"

function currentLanguage(): DashboardLanguage {
	const language = getI18n()?.resolvedLanguage
	return isDashboardLanguage(language) ? language : "en"
}

const LanguageContext = createContext<{
	language: DashboardLanguage
	setLanguage: (language: DashboardLanguage) => void
} | null>(null)

export function LanguageProvider({ children }: { children: ReactNode }) {
	const [language, setLanguageState] = useState<DashboardLanguage>(currentLanguage)

	const setLanguage = useCallback((next: DashboardLanguage) => {
		setLanguageState(next)
		window.localStorage.setItem(LANGUAGE_STORAGE_KEY, next)
		void changeLanguage(next)
	}, [])

	useEffect(() => {
		document.documentElement.lang = language
	}, [language])

	const value = useMemo(() => ({ language, setLanguage }), [language, setLanguage])
	return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
}

export function useLanguage() {
	const context = useContext(LanguageContext)
	if (!context) {
		throw new Error("useLanguage must be used within LanguageProvider")
	}
	return context
}
