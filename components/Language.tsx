import { h, createContext } from 'preact';
import { useCallback, useContext, useState, useEffect } from 'preact/hooks';

import './Language.css';

const LANG_KEY = CC_GLOBAL ? 'globalLanguage' : 'language';
function readDefaultLanguage(): string {
    try {
        const saved = localStorage.getItem(LANG_KEY);
        if (saved) return saved;
    } catch {
        // Blocked storage leaves the language on its default.
    }
    if (CC_GLOBAL) return 'en-global';
    try {
        return navigator.language.startsWith('ja') ? 'ja' : 'en-ja';
    } catch {
        return 'en-global';
    }
}
const defaultLanguage = readDefaultLanguage();

export function useLanguageSelect() {
    const p = useState(defaultLanguage);
    useEffect(() => {
        try {
            localStorage.setItem(LANG_KEY, p[0]);
        } catch {
            // The choice lasts for this page.
        }
    }, [p[0]]);
    return p;
}

export const Language = createContext(defaultLanguage);

export function useLanguage() {
    return useContext(Language);
}

export function LanguageSelect(props) {
	const change = useCallback((e) => props.setLanguage(e.target.value), [props.setLanguage])

	return (
		<select class="langSelect" value={props.language} onChange={change}>
			<option value="en">English</option>
			<option value="ja">日本語</option>
			<option value="en-ja">English with Japanese skill names</option>
		</select>
	);
}
