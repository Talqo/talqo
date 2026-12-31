import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"

import { type DashboardLanguage, isDashboardLanguage } from "./languages"

export const LANGUAGE_STORAGE_KEY = "talqo-language"

const LanguageContext = createContext<{
	language: DashboardLanguage
	setLanguage: (language: DashboardLanguage) => void
} | null>(null)

export function LanguageProvider({ children }: { children: ReactNode }) {
	const { i18n } = useTranslation()
	const language: DashboardLanguage = isDashboardLanguage(i18n.resolvedLanguage) ? i18n.resolvedLanguage : "en"

	const setLanguage = useCallback(
		(next: DashboardLanguage) => {
			window.localStorage.setItem(LANGUAGE_STORAGE_KEY, next)
			void i18n.changeLanguage(next)
		},
		[i18n],
	)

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
