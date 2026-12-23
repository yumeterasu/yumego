"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// Same look as /login, for the staff code (入退出記録 page only). English only:
// this page is used by Thai staff.
export default function StaffLoginPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/staff-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) {
        setError("Incorrect code");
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
        <h1 className="text-xl font-bold text-center">
          Yumego
          <span className="block text-sm font-normal text-gray-500">Entry/Exit Log</span>
        </h1>
        <input
          type="password"
          inputMode="numeric"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Code"
          className="border rounded px-3 py-3 text-center text-lg"
          autoFocus
          required
        />
        <button
          type="submit"
          disabled={submitting || !code}
          className="rounded-full bg-green-600 text-white py-3 font-semibold disabled:opacity-40"
        >
          {submitting ? "Checking..." : "Enter"}
        </button>
        {error && <p className="text-red-600 text-sm text-center">{error}</p>}
      </form>
    </main>
  );
}
