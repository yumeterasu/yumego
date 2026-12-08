"use client";

import { useCallback, useEffect, useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useSelectedClass } from "@/hooks/useSelectedClass";
import { useExtraClasses } from "@/hooks/useExtraClasses";
import { classNameToEnglish } from "@/lib/classes";
import { apiFetch, SessionExpiredError } from "@/lib/apiFetch";
import { SkeletonBlock } from "@/components/Skeleton";
import type { Student, AttendanceStatus } from "@/lib/sheets";

type AttendanceRecord = { date: string; studentId: string; status: AttendanceStatus };

const MONTH_EN = [
  "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar",
];

// 遅刻/早退 count toward 出席日数; 出席停止 does not.
function countsAsPresent(status: AttendanceStatus): boolean {
  return status === "present" || status === "late" || status === "early_leave";
}

// Japanese school year: April through March. monthNum is the calendar
// month (1-12); yearOffset is 0 for Apr-Dec, 1 for Jan-Mar (next
// calendar year relative to the fiscal year's start year).
const FISCAL_MONTHS: { monthNum: number; yearOffset: 0 | 1 }[] = [
  { monthNum: 4, yearOffset: 0 },
  { monthNum: 5, yearOffset: 0 },
  { monthNum: 6, yearOffset: 0 },
  { monthNum: 7, yearOffset: 0 },
  { monthNum: 8, yearOffset: 0 },
  { monthNum: 9, yearOffset: 0 },
  { monthNum: 10, yearOffset: 0 },
  { monthNum: 11, yearOffset: 0 },
  { monthNum: 12, yearOffset: 0 },
  { monthNum: 1, yearOffset: 1 },
  { monthNum: 2, yearOffset: 1 },
  { monthNum: 3, yearOffset: 1 },
];

function defaultFiscalYearStart(): number {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  return m >= 4 ? y : y - 1;
}

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

/** Count of school days between start and end ("YYYY-MM-DD", inclusive) --
 *  skips any date in closedDates. Saturdays/Sundays only count when
 *  hasRecord(date) says this student has an actual attendance record that
 *  day (e.g. a one-off Saturday event) -- otherwise weekends are skipped.
 *  Used for 登園日数. */
function countSchoolDays(
  start: string,
  end: string,
  closedDates: Set<string>,
  hasRecord?: (dateStr: string) => boolean
): number {
  let count = 0;
  const cur = new Date(start + "T00:00:00");
  const last = new Date(end + "T00:00:00");
  while (cur <= last) {
    const dow = cur.getDay();
    const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(
      cur.getDate()
    ).padStart(2, "0")}`;
    const isWeekend = dow === 0 || dow === 6;
    if (!closedDates.has(dateStr) && (!isWeekend || hasRecord?.(dateStr))) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

function SummaryPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { selectedClass, loaded } = useSelectedClass();
  const { enNames: extraClassEnNames } = useExtraClasses();

  const fiscalYearParamRaw = searchParams.get("fiscalYear");
  const fiscalYearParam = Number(fiscalYearParamRaw);
  const hasValidFiscalYearParam = fiscalYearParamRaw !== null && Number.isInteger(fiscalYearParam);
  const [fiscalYearStart, setFiscalYearStart] = useState(() =>
    hasValidFiscalYearParam ? fiscalYearParam : defaultFiscalYearStart()
  );
  const [students, setStudents] = useState<Student[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  // Merged Master holidays + this class's own calendar overrides, for
  // 登園日数 (see countSchoolDays) -- same merge the monthly Dashboard
  // already builds for its own holiday handling.
  const [closedDates, setClosedDates] = useState<Set<string>>(new Set());
  const [savingRemarkId, setSavingRemarkId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!selectedClass) return;
    setLoading(true);
    setError(null);
    try {
      const [studentsRes, summaryRes, holidaysRes, overridesRes] = await Promise.all([
        apiFetch(`/api/students?class=${encodeURIComponent(selectedClass)}`),
        apiFetch(
          `/api/attendance/summary?class=${encodeURIComponent(selectedClass)}&fiscalYear=${fiscalYearStart}`
        ),
        apiFetch("/api/calendar/master"),
        apiFetch(`/api/calendar/class?class=${encodeURIComponent(selectedClass)}`),
      ]);
      if (!studentsRes.ok || !summaryRes.ok) throw new Error("failed");
      const studentsData = await studentsRes.json();
      const summaryData = await summaryRes.json();
      const loadedStudents: Student[] = studentsData.students ?? [];
      setStudents(loadedStudents);
      setRecords(summaryData.records ?? []);
      setRemarks(
        Object.fromEntries(loadedStudents.map((s) => [s.studentId, s.remark ?? ""]))
      );

      // Holidays are secondary (登園日数 degrades to counting weekends out
      // but not holidays if this fails) -- never fail the whole page load
      // over them.
      const holidayDates: { date: string }[] = holidaysRes.ok
        ? ((await holidaysRes.json()).holidays ?? [])
        : [];
      const classOverrides: { date: string; isOpen: boolean }[] = overridesRes.ok
        ? ((await overridesRes.json()).overrides ?? [])
        : [];
      const closed = new Set(holidayDates.map((h) => h.date));
      for (const o of classOverrides) {
        if (o.isOpen) closed.delete(o.date);
        else closed.add(o.date);
      }
      setClosedDates(closed);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setError("__SESSION_EXPIRED__");
      } else {
        setError("データの取得に失敗しました / Failed to load data");
      }
    } finally {
      setLoading(false);
    }
  }, [selectedClass, fiscalYearStart]);

  async function handleRemarkBlur(studentId: string, value: string) {
    const original = students.find((s) => s.studentId === studentId)?.remark ?? "";
    if (value === original) return; // nothing changed, skip the request

    setSavingRemarkId(studentId);
    setError(null);
    try {
      const res = await fetch("/api/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, remark: value }),
      });
      if (!res.ok) throw new Error("failed");
      setStudents((prev) =>
        prev.map((s) => (s.studentId === studentId ? { ...s, remark: value } : s))
      );
    } catch {
      setError("備考の保存に失敗しました / Failed to save note");
      setRemarks((prev) => ({ ...prev, [studentId]: original })); // revert
    } finally {
      setSavingRemarkId(null);
    }
  }

  useEffect(() => {
    if (!loaded) return;
    if (!selectedClass) {
      router.replace("/");
      return;
    }
    load();
  }, [loaded, selectedClass, router, load]);

  if (!loaded || !selectedClass) return null;

  // studentId -> startDate/endDate ("" if none) -- a record dated before a
  // student's own startDate, or after their endDate, is excluded from
  // every count below, same as the monthly Dashboard. See
  // Student.startDate/endDate.
  const startDateByStudent = new Map(students.map((s) => [s.studentId, s.startDate]));
  const endDateByStudent = new Map(students.map((s) => [s.studentId, s.endDate]));

  // Collapse to one status per student+date first (mirrors the monthly
  // Dashboard's per-day Map) — otherwise a stray duplicate row for the same
  // day would be counted twice here even though the monthly view only ever
  // shows/counts it once, making the two pages disagree.
  const dedupedByStudentDate = new Map<string, AttendanceStatus>();
  for (const r of records) {
    const start = startDateByStudent.get(r.studentId);
    if (start && r.date < start) continue; // before this student's start date
    const end = endDateByStudent.get(r.studentId);
    if (end && r.date > end) continue; // after this student's end date
    dedupedByStudentDate.set(`${r.studentId}|${r.date}`, r.status);
  }

  // studentId -> monthIndex(0-11, Apr..Mar) -> present day count
  const counts = new Map<string, number[]>();
  for (const s of students) counts.set(s.studentId, new Array(12).fill(0));

  // studentId -> earliest recorded date in the whole fiscal year (any
  // status), for the startDate-not-set fallback -- a stable date reused
  // for every month, not re-detected per month.
  const earliestRecordByStudent = new Map<string, string>();

  for (const [key, status] of dedupedByStudentDate) {
    const [studentId, date] = key.split("|");
    const y = Number(date.slice(0, 4));
    const m = Number(date.slice(5, 7));
    const monthIndex = FISCAL_MONTHS.findIndex(
      (fm) => fm.monthNum === m && fiscalYearStart + fm.yearOffset === y
    );
    if (monthIndex === -1) continue;

    if (countsAsPresent(status)) {
      const arr = counts.get(studentId);
      if (arr) arr[monthIndex]++;
    }

    const existing = earliestRecordByStudent.get(studentId);
    if (!existing || date < existing) earliestRecordByStudent.set(studentId, date);
  }

  // 登園日数 total -- same per-month fallback as the monthly Dashboard's
  // single-month version, walked over all 12 fiscal months and summed
  // (counts each month's full school-day total, not just up to today; a
  // weekend counts for a student who has an actual record on it).
  const enrolledTotalByStudent = new Map<string, number>();
  for (const s of students) {
    const effectiveStart = s.startDate || earliestRecordByStudent.get(s.studentId);
    let total = 0;
    for (let monthIndex = 0; monthIndex < FISCAL_MONTHS.length; monthIndex++) {
      const { monthNum, yearOffset } = FISCAL_MONTHS[monthIndex];
      const y = fiscalYearStart + yearOffset;
      const monthStart = `${y}-${String(monthNum).padStart(2, "0")}-01`;
      const monthEnd = `${y}-${String(monthNum).padStart(2, "0")}-${String(
        daysInMonth(y, monthNum)
      ).padStart(2, "0")}`;

      if (!effectiveStart) continue;

      const rangeStart = effectiveStart > monthStart ? effectiveStart : monthStart;
      let rangeEnd = monthEnd;
      if (s.endDate && s.endDate < rangeEnd) rangeEnd = s.endDate;
      if (rangeStart <= rangeEnd) {
        total += countSchoolDays(
          rangeStart,
          rangeEnd,
          closedDates,
          (d) => dedupedByStudentDate.has(`${s.studentId}|${d}`)
        );
      }
    }
    enrolledTotalByStudent.set(s.studentId, total);
  }

  return (
    <main className="min-h-screen p-4 sm:p-6 flex flex-col gap-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold page-title">{selectedClass}</h1>
          <p className="text-xs text-gray-400">
            {classNameToEnglish(selectedClass, extraClassEnNames)}
          </p>
          <p className="text-sm text-gray-500">
            年間まとめ
            <span className="ml-1 text-xs text-gray-400">Annual Summary</span>
          </p>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <Link
            href="/dashboard"
            className="rounded-full bg-gray-100 text-gray-600 px-4 py-2.5 text-sm font-semibold"
          >
            ← 出席簿に戻る
            <span className="block text-[10px] font-normal opacity-70">
              Back to attendance
            </span>
          </Link>
          <Link
            href="/"
            className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center shrink-0"
            aria-label="トップページ / Home"
          >
            🏠
          </Link>
          <div className="w-px h-6 bg-gray-300 mx-1" aria-hidden="true" />
          <button
            onClick={() => window.print()}
            className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center shrink-0"
            aria-label="印刷 / Print"
          >
            🖨️
          </button>
          <button
            onClick={() =>
              (window.location.href = `/api/export/annual?class=${encodeURIComponent(
                selectedClass
              )}&fiscalYear=${fiscalYearStart}`)
            }
            className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center shrink-0"
            aria-label="Excelエクスポート / Excel Export"
          >
            📊
          </button>
        </div>
      </div>

      <div className="flex items-center justify-center gap-4 print:hidden">
        <button
          onClick={() => setFiscalYearStart((y) => y - 1)}
          className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
          aria-label="前年度 / Previous fiscal year"
        >
          ◀
        </button>
        <p className="text-lg font-bold w-40 text-center">
          {fiscalYearStart}年度
        </p>
        <button
          onClick={() => setFiscalYearStart((y) => y + 1)}
          className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
          aria-label="翌年度 / Next fiscal year"
        >
          ▶
        </button>
      </div>

      <p className="text-lg font-bold text-center hidden print:block">
        {fiscalYearStart}年度
      </p>

      <p className="text-xs text-gray-400 text-center print:hidden">
        各月の出席した日数（{fiscalYearStart}年4月〜{fiscalYearStart + 1}年3月）
        <span className="block">
          Present days per month (Apr {fiscalYearStart} – Mar {fiscalYearStart + 1})
        </span>
      </p>

      {error && (
        <div className="flex flex-col items-center gap-2 print:hidden">
          <p className="text-red-600 text-sm text-center">
            {error === "__SESSION_EXPIRED__"
              ? "セッションの有効期限が切れました / Your session has expired"
              : error}
          </p>
          <button
            onClick={error === "__SESSION_EXPIRED__" ? () => window.location.reload() : () => load()}
            className="rounded-full bg-brand-600 hover:bg-brand-700 text-white px-8 py-4 text-base font-semibold"
          >
            {error === "__SESSION_EXPIRED__" ? "🔄 ページを再読み込み" : "🔄 再読み込み"}
            <span className="block text-xs font-normal opacity-80">
              {error === "__SESSION_EXPIRED__" ? "Reload page" : "Retry"}
            </span>
          </button>
        </div>
      )}

      {loading ? (
        <SkeletonBlock />
      ) : students.length === 0 ? (
        <p className="text-gray-500 text-sm text-center">
          このクラスにはまだ生徒が登録されていません
          <span className="block text-xs">No students registered in this class yet</span>
        </p>
      ) : (
        <div className="overflow-x-auto border border-gray-300 rounded-xl">
          <table className="text-sm border-collapse min-w-max print-table-annual">
            <thead>
              <tr>
                <th className="sticky left-0 bg-gray-100 border border-gray-300 px-3 py-1 text-left whitespace-nowrap z-10">
                  名前
                  <span className="block text-[9px] font-normal text-gray-400">Name</span>
                </th>
                {FISCAL_MONTHS.map((fm, idx) => (
                  <th
                    key={fm.monthNum}
                    className="border border-gray-300 px-2 py-2 text-center bg-gray-50 w-12 whitespace-nowrap"
                  >
                    {fm.monthNum}月
                    <span className="block text-[9px] font-normal text-gray-400">
                      {MONTH_EN[idx]}
                    </span>
                  </th>
                ))}
                <th className="border border-gray-300 px-2 py-2 bg-green-50 text-green-800 w-20 whitespace-nowrap">
                  出席日数
                  <span className="block text-[9px] font-normal">Present Days</span>
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-blue-50 text-blue-800 w-20 whitespace-nowrap">
                  登園日数
                  <span className="block text-[9px] font-normal">Days enrolled</span>
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-gray-50 text-gray-700 w-40 whitespace-nowrap">
                  備考
                  <span className="block text-[9px] font-normal text-gray-400">Notes</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {students.map((s, i) => {
                const monthCounts = counts.get(s.studentId) ?? new Array(12).fill(0);
                const total = monthCounts.reduce((a, b) => a + b, 0);
                const enrolledTotal = enrolledTotalByStudent.get(s.studentId) ?? 0;

                return (
                  <tr key={s.studentId} className={i % 2 === 1 ? "bg-gray-50/50" : ""}>
                    <td className="sticky left-0 bg-white border border-gray-300 px-3 py-1 whitespace-nowrap leading-tight">
                      {s.nameKanji}
                      {s.nameEnglish && (
                        <span className="block text-[10px] text-gray-400">
                          {s.nameEnglish}
                        </span>
                      )}
                    </td>
                    {monthCounts.map((count, idx) => (
                      <td key={idx} className="text-center border border-gray-300 py-1">
                        {count > 0 ? count : ""}
                      </td>
                    ))}
                    <td className="text-center border border-gray-300 font-semibold text-green-700">
                      {total}
                    </td>
                    <td className="text-center border border-gray-300 font-semibold text-blue-700">
                      {enrolledTotal}
                    </td>
                    <td className="border border-gray-300 p-0">
                      <input
                        value={remarks[s.studentId] ?? ""}
                        onChange={(e) =>
                          setRemarks((prev) => ({
                            ...prev,
                            [s.studentId]: e.target.value,
                          }))
                        }
                        onBlur={(e) => handleRemarkBlur(s.studentId, e.target.value)}
                        disabled={savingRemarkId === s.studentId}
                        placeholder={savingRemarkId === s.studentId ? "保存中... / Saving..." : ""}
                        className="w-full h-full px-2 py-1 text-sm outline-none focus:bg-blue-50 disabled:bg-gray-50"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}

export default function SummaryPage() {
  return (
    <Suspense fallback={null}>
      <SummaryPageInner />
    </Suspense>
  );
}
