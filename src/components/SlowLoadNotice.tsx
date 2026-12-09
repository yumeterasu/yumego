"use client";

import { useEffect, useState } from "react";

/**
 * Shown on top of a skeleton while data is loading. Stays hidden for the
 * first ~2s (a normal load never shows it), then tells the teacher the
 * page is still talking to the server, and after ~8s that the server is
 * busy and to keep waiting -- the Sheets client retries automatically
 * when Google's per-minute quota is briefly full (see getSheetsClient),
 * which can make a load take 10-20s. Render it only while loading: it
 * restarts its timers each time it mounts.
 */
export default function SlowLoadNotice() {
  const [stage, setStage] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    const t1 = setTimeout(() => setStage(1), 2000);
    const t2 = setTimeout(() => setStage(2), 8000);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  if (stage === 0) return null;
  return (
    <div className="absolute inset-0 flex items-start justify-center pt-24 pointer-events-none">
      <div
        role="status"
        className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-white px-6 py-4 shadow-sm"
      >
        <span className="h-5 w-5 shrink-0 rounded-full border-2 border-blue-200 border-t-blue-600 animate-spin" />
        <p className="text-sm font-semibold text-gray-700">
          {stage === 1
            ? "サーバーにデータを確認しています…"
            : "サーバーが混み合っています。このままお待ちください…"}
          <span className="block text-xs font-normal text-gray-500">
            {stage === 1
              ? "Checking data with the server…"
              : "The server is busy — please keep waiting, it will load automatically."}
          </span>
        </p>
      </div>
    </div>
  );
}
