"use client";

import { useSyncExternalStore } from "react";

// Language of the staff pages (/staff, /staff/login): English for Thai
// staff, Japanese for Japanese staff. Remembered per device in localStorage,
// like the selected class. Display only -- what gets saved never changes.
export type StaffLang = "en" | "ja";

const KEY = "yumego_staff_lang";
const listeners = new Set<() => void>();

function read(): StaffLang {
  try {
    return localStorage.getItem(KEY) === "ja" ? "ja" : "en";
  } catch {
    return "en";
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useStaffLang(): [StaffLang, (lang: StaffLang) => void] {
  const lang = useSyncExternalStore(subscribe, read, () => "en" as StaffLang);
  const setLang = (next: StaffLang) => {
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // private mode etc. -- the switch still works until the page reloads
    }
    listeners.forEach((cb) => cb());
  };
  return [lang, setLang];
}

export function StaffLangSwitch({
  lang,
  onChange,
}: {
  lang: StaffLang;
  onChange: (lang: StaffLang) => void;
}) {
  const option = (value: StaffLang, label: string) => (
    <button
      type="button"
      onClick={() => onChange(value)}
      aria-pressed={lang === value}
      className={`rounded-full px-3 py-1.5 text-sm font-semibold ${
        lang === value ? "bg-white text-gray-800 shadow-sm" : "text-gray-500"
      }`}
    >
      {label}
    </button>
  );
  return (
    <div className="inline-flex rounded-full bg-gray-100 p-1 shrink-0" role="group" aria-label="Language / 言語">
      {option("en", "EN")}
      {option("ja", "日本語")}
    </div>
  );
}
