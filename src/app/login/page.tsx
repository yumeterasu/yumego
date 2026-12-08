"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bi } from "@/components/Bilingual";
import { KinderTitle } from "@/components/KinderDecor";

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        setError("パスワードが違います / Incorrect password");
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const next = params.get("next") || "/";
      router.replace(next);
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-4 w-full max-w-sm bg-white rounded-[2rem] border-2 border-gray-200 shadow-md px-7 pt-6 pb-8"
      >
        <h1 className="sr-only">Yumego</h1>
        <KinderTitle small />
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="パスワード / Password"
          className="border-2 border-gray-200 rounded-full px-4 py-3 text-center text-lg bg-gray-50 focus:outline-none focus:border-brand-400 focus:bg-white"
          autoFocus
          required
        />
        <button
          type="submit"
          disabled={submitting || !password}
          className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-3 font-semibold disabled:opacity-40"
        >
          {submitting ? (
            <Bi ja="確認中..." en="Checking..." />
          ) : (
            <Bi ja="ログイン" en="Log in" />
          )}
        </button>
        {error && (
          <p className="text-red-600 text-sm text-center">{error}</p>
        )}
      </form>
    </main>
  );
}
