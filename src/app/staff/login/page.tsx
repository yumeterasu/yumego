"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useStaffLang, StaffLangSwitch } from "@/components/StaffLang";

// Same look as /login, for the staff code (入退出記録 page only). English,
// Japanese or Thai, with the same EN / ไทย / 日本語 switch as the staff page.
export default function StaffLoginPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [lang, setLang] = useStaffLang();
  const t = (ja: string, en: string, th: string) => (lang === "ja" ? ja : lang === "th" ? th : en);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(false);
    try {
      const res = await fetch("/api/staff-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const next = params.get("next") ?? "";
      // Only ever go back to the staff page, never anywhere else.
      router.replace(next.startsWith("/staff") && !next.startsWith("/staff/") ? next : "/staff");
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4 w-full max-w-xs">
        <div className="self-center">
          <StaffLangSwitch lang={lang} onChange={setLang} />
        </div>
        <h1 className="text-xl font-bold text-center">
          Yumego
          <span className="block text-sm font-normal text-gray-500">
            {t("入退出記録", "Entry/Exit Log", "บันทึกเข้า-ออก")}
          </span>
        </h1>
        <input
          type="password"
          inputMode="numeric"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder={t("コード", "Code", "รหัส")}
          className="border rounded px-3 py-3 text-center text-lg"
          autoFocus
          required
        />
        <button
          type="submit"
          disabled={submitting || !code}
          className="rounded-full bg-green-600 text-white py-3 font-semibold disabled:opacity-40"
        >
          {submitting ? t("確認中...", "Checking...", "กำลังตรวจสอบ...") : t("入る", "Enter", "เข้า")}
        </button>
        {error && (
          <p className="text-red-600 text-sm text-center">{t("コードが違います", "Incorrect code", "รหัสไม่ถูกต้อง")}</p>
        )}
      </form>
    </main>
  );
}
