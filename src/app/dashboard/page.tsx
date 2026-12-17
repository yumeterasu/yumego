"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSelectedClass } from "@/hooks/useSelectedClass";
import { useExtraClasses } from "@/hooks/useExtraClasses";
import { useClassTeachers } from "@/hooks/useClassTeachers";
import { classNameToBranchGrade, classNameToEnglish } from "@/lib/classes";
import HeadcountDashboard from "./HeadcountDashboard";
import { apiFetch, SessionExpiredError } from "@/lib/apiFetch";
import type { Student, AttendanceStatus, AbsenceReason } from "@/lib/sheets";
import type { AbsenceBucket } from "@/lib/absenceReasons";
import { enqueue, flushQueue, getQueue } from "@/lib/offlineQueue";
import Select from "@/components/Select";
import { SkeletonBlock } from "@/components/Skeleton";
import SlowLoadNotice from "@/components/SlowLoadNotice";

// English names for the 5 attendance statuses, used only in the edit
// popup's buttons — NOT in the compact day-by-day grid cells (出/欠/遅/
// 早/出停 stay Japanese-only there, no room to spare).
const STATUS_EN: Record<AttendanceStatus, string> = {
  present: "Present",
  absent: "Absent",
  late: "Late",
  early_leave: "Early leave",
  suspended: "Suspended (illness)",
};

const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

type AttendanceRecord = {
  date: string;
  studentId: string;
  status: AttendanceStatus;
  reason: string;
};

// 出席確認 overlay's per-student state — everyone starts present, only
// students tapped-out show up here (mirrors the old /attendance page).
type Absence = { status: AbsenceBucket | "late" | "early_leave"; reason: string };

function addDays(dateStr: string, delta: number) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d + delta);
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function formatDateLabel(dateStr: string) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return `${y}年${m}月${d}日(${WEEKDAY_LABELS[dow]})`;
}

// Prefill from whatever's already recorded for this exact date -- e.g. a
// half-finished backfill -- instead of wiping it back to "everyone present"
// every time the date changes.
function computeExistingAbsences(records: AttendanceRecord[], forDate: string): Map<string, Absence> {
  const existing = new Map<string, Absence>();
  for (const r of records) {
    if (r.date !== forDate || r.status === "present") continue;
    existing.set(r.studentId, { status: r.status as Absence["status"], reason: r.reason ?? "" });
  }
  return existing;
}

type EditingCell = {
  studentId: string;
  studentLabel: string;
  date: string;
  currentStatus: AttendanceStatus | null;
  currentReason: string;
};

// Friendly Japanese label for a status+reason pair, used in the
// confirm-before-change dialog — prefers the specific reason text (e.g.
// "病欠", "コロナ") over the generic 欠席/出席停止 when one was given.
function statusChangeLabel(status: AttendanceStatus | null, reason: string): string {
  if (status === null) return "空欄（未確認）";
  if (status === "present") return "出席";
  if (status === "late") return "遅刻";
  if (status === "early_leave") return "早退";
  return reason || (status === "suspended" ? "出席停止" : "欠席");
}

// Which button in the edit popup matches the cell's CURRENT value — 欠
// alone doesn't say whether it was 都合欠/病欠/インフルエンザ/etc, so the
// popup highlights the exact one that's actually set (thick ring border).
function isCurrentSelection(
  cell: EditingCell,
  status: AttendanceStatus | null,
  reason: string = ""
): boolean {
  return cell.currentStatus === status && cell.currentReason === reason;
}

// True when the current value is a non-blank status/reason that doesn't
// match any of the fixed buttons — i.e. it was set via a custom "その他"
// reason, so that button is the one to highlight instead.
function isCurrentOther(cell: EditingCell, reasonOptions: AbsenceReason[]): boolean {
  if (cell.currentStatus === null) return false;
  if (
    cell.currentStatus === "present" ||
    cell.currentStatus === "late" ||
    cell.currentStatus === "early_leave"
  ) {
    return false;
  }
  return !reasonOptions.some(
    (o) => o.status === cell.currentStatus && o.label === cell.currentReason
  );
}

// 遅刻/早退 count toward 出 (present); 出席停止 counts toward 欠 (absent).
function countsAsPresent(status: AttendanceStatus): boolean {
  return status === "present" || status === "late" || status === "early_leave";
}

const STATUS_DISPLAY: Record<AttendanceStatus, { label: string; className: string }> = {
  present: { label: "出", className: "text-green-600" },
  absent: { label: "欠", className: "text-red-600" },
  late: { label: "遅", className: "text-amber-600" },
  early_leave: { label: "早", className: "text-blue-600" },
  suspended: { label: "出停", className: "text-purple-700 text-xs" },
};

function daysInMonth(year: number, month: number) {
  // month is 1-based
  return new Date(year, month, 0).getDate();
}

// Sunday red, Saturday blue — the day-column header and its cells share
// this same day-of-week -> color mapping, just at different opacity/text
// weight for header vs. body cells.
function weekendHeaderClasses(dow: number): string {
  if (dow === 0) return "bg-red-200 text-red-800";
  if (dow === 6) return "bg-blue-200 text-blue-800";
  return "bg-gray-50";
}
function weekendCellClasses(dow: number): string {
  if (dow === 0) return "bg-red-100";
  if (dow === 6) return "bg-blue-100";
  return "";
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function formatDate(d: Date) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function todayDateString() {
  return formatDate(new Date());
}

/** Which Japanese school year (Apr-Mar) a "YYYY-MM" month belongs to,
 *  returned as the fiscal year's starting calendar year. */
function yearMonthToFiscalYearStart(yearMonth: string): number {
  const [y, m] = yearMonth.split("-").map(Number);
  return m >= 4 ? y : y - 1;
}

/** Every weekday (Mon-Fri) between start and end, inclusive, YYYY-MM-DD. */
function weekdayRange(start: string, end: string): string[] {
  const dates: string[] = [];
  const cur = new Date(start + "T00:00:00");
  const last = new Date(end + "T00:00:00");
  while (cur <= last) {
    const dow = cur.getDay();
    if (dow !== 0 && dow !== 6) dates.push(formatDate(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

/** Every Saturday/Sunday between start and end, inclusive, YYYY-MM-DD. */
function weekendRange(start: string, end: string): string[] {
  const dates: string[] = [];
  const cur = new Date(start + "T00:00:00");
  const last = new Date(end + "T00:00:00");
  while (cur <= last) {
    const dow = cur.getDay();
    if (dow === 0 || dow === 6) dates.push(formatDate(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

/** weekdayRange, further excluding any date before the given student's own
 *  startDate or after their endDate ("" = no restriction on that end) --
 *  see Student.startDate/endDate. */
function eligibleWeekdayRange(
  start: string,
  end: string,
  studentStartDate: string,
  studentEndDate: string
): string[] {
  let dates = weekdayRange(start, end);
  if (studentStartDate) dates = dates.filter((d) => d >= studentStartDate);
  if (studentEndDate) dates = dates.filter((d) => d <= studentEndDate);
  return dates;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default function DashboardPage() {
  const router = useRouter();
  const { selectedClass, loaded } = useSelectedClass();
  const { classes: extraClassList, enNames: extraClassEnNames } = useExtraClasses();

  // ExtraClass.kind === "headcount" classes have no student roster at all —
  // the whole grid/check-in UI below doesn't apply to them, so this page
  // branches to a much simpler 3-number entry form instead (see the
  // `isHeadcountClass` early return further down).
  const isHeadcountClass =
    extraClassList.find((c) => `${c.branch}　${c.suffix}` === selectedClass)?.kind ===
    "headcount";

  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1); // 1-based

  const [students, setStudents] = useState<Student[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  // studentId -> this MONTH's check1/2/3 state — チェック1/2/3 are scoped
  // per class+month now (checking one in August has no bearing on
  // September), not a permanent property of the student.
  const [monthlyChecks, setMonthlyChecks] = useState<
    Record<string, { check1: boolean; check2: boolean; check3: boolean }>
  >({});
  // Dates this class's calendar says are closed (カレンダー管理: Master
  // holidays, minus/plus this class's own overrides) — a still-blank cell
  // on one of these dates shows 祝 as a reference default instead of
  // truly empty, but stays fully editable (tap it to override to 出, same
  // as any other cell).
  const [closedDates, setClosedDates] = useState<Set<string>>(new Set());
  // studentId -> earliest attendance record this fiscal year, for the
  // 登園日数 startDate-not-set fallback -- a stable per-student date, not
  // re-detected per month (see yearMonthToFiscalYearStart above).
  const [earliestRecordByStudent, setEarliestRecordByStudent] = useState<Map<string, string>>(
    new Map()
  );
  // School-wide quick-pick reasons for the 欠/出停 buttons in the edit
  // popup — cosmetic only; "その他" is always available regardless.
  const [reasonOptions, setReasonOptions] = useState<AbsenceReason[]>([]);
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [savingRemarkId, setSavingRemarkId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { teacherNames: classTeachers } = useClassTeachers();
  // A single save in the table failed (note, check, header, cell edit).
  // Kept apart from `error` (= the month could not be loaded) so the table
  // stays on screen; it used to be replaced by a lone 再読み込み button.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  // 出席確認 overlay — replaces what used to be a full navigation to
  // /attendance. Stays on this page (mirrors 送迎's 登園確認/降園確認
  // overlay pattern) so ◀/▶ day-nav never triggers a route change.
  const [showAttendance, setShowAttendance] = useState(false);
  const [attendanceDate, setAttendanceDate] = useState(todayDateString());
  const [attendanceStudents, setAttendanceStudents] = useState<Student[]>([]);
  const [attendanceAbsences, setAttendanceAbsences] = useState<Map<string, Absence>>(new Map());
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [attendanceError, setAttendanceError] = useState<string | null>(null);
  const [attendanceSubmitting, setAttendanceSubmitting] = useState(false);
  const [attendanceSubmitted, setAttendanceSubmitted] = useState(false);
  const [attendanceQueuedOffline, setAttendanceQueuedOffline] = useState(false);
  const [attendanceShowConfirmModal, setAttendanceShowConfirmModal] = useState(false);
  // Set when the server was reached but the save failed (quota, server
  // error...). Shown inside the confirm popup -- nothing was recorded, so
  // the teacher must be told plainly and be able to send again.
  const [attendanceSubmitFailed, setAttendanceSubmitFailed] = useState<string | null>(null);
  // Set when the login expired mid-submit: what the teacher entered was
  // kept on the device (offline queue) and is sent after logging in again.
  const [attendanceSessionExpired, setAttendanceSessionExpired] = useState(false);
  const [attendancePendingCount, setAttendancePendingCount] = useState(0);
  const [attendanceSyncing, setAttendanceSyncing] = useState(false);
  const [attendanceReasonPickerFor, setAttendanceReasonPickerFor] = useState<{
    studentId: string;
    label: string;
  } | null>(null);
  const [attendanceShowOtherInput, setAttendanceShowOtherInput] = useState(false);
  const [attendanceOtherText, setAttendanceOtherText] = useState("");
  const [attendanceOtherStatus, setAttendanceOtherStatus] = useState<AbsenceBucket>("absent");
  // Caches the currently-loaded class+month's attendance records so ◀/▶
  // within the same month never re-fetches or flashes a loading state.
  const attendanceMonthCacheRef = useRef<{
    className: string;
    yearMonth: string;
    records: AttendanceRecord[];
  } | null>(null);

  // Keep that cache in step with every write made from this page. Without
  // this, re-opening 出席確認 (or ◀/▶ back to a day just submitted) rebuilt
  // the screen from the pre-write snapshot -- children just marked absent
  // showed as present again, and confirming would overwrite the real
  // record with that stale view. `rows` replaces the given students' entry
  // for `date`; `removeIds` drops entries (a cell cleared back to blank).
  // A different class/month than the cached one is simply not affected.
  function patchAttendanceCache(
    className: string,
    date: string,
    rows: { studentId: string; status: AttendanceStatus; reason: string }[],
    removeIds: string[] = []
  ) {
    const cache = attendanceMonthCacheRef.current;
    if (!cache || cache.className !== className || cache.yearMonth !== date.slice(0, 7)) return;
    const touched = new Set([...rows.map((r) => r.studentId), ...removeIds]);
    cache.records = [
      ...cache.records.filter((r) => !(r.date === date && touched.has(r.studentId))),
      ...rows.map((r) => ({ date, className, timestamp: "", ...r })),
    ];
  }

  // For writes that touch many days at once (期間で登録, 特定の日を削除):
  // drop the cache so the next 出席確認 open fetches fresh data.
  function invalidateAttendanceCache() {
    attendanceMonthCacheRef.current = null;
  }

  // Brief corner notification when a チェック1/2/3 box gets unchecked —
  // lighter-weight than a confirm dialog (these boxes get tapped many
  // times a day and any mistake is immediately visible in the same
  // table), but still surfaces that it happened.
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = setTimeout(() => setToast(null), 3000);
  }, []);
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [showOtherInput, setShowOtherInput] = useState(false);
  const [otherText, setOtherText] = useState("");
  const [otherStatus, setOtherStatus] = useState<AbsenceBucket>("absent");

  // Bulk "register a date range in advance" modal (e.g. a known 出席停止
  // period). Unlike single-cell taps, this is allowed to write future
  // dates since opening the modal and picking a range is a deliberate act.
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkStudentId, setBulkStudentId] = useState("");
  const [bulkStartDate, setBulkStartDate] = useState(todayDateString());
  const [bulkEndDate, setBulkEndDate] = useState(todayDateString());
  const [bulkShowOtherInput, setBulkShowOtherInput] = useState(false);
  const [bulkOtherText, setBulkOtherText] = useState("");
  const [bulkOtherStatus, setBulkOtherStatus] = useState<AbsenceBucket>("absent");
  const [bulkApplying, setBulkApplying] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(
    null
  );
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState<{
    status: AttendanceStatus;
    reason: string;
    displayLabel: string;
  } | null>(null);

  // "Clear a whole day" modal — undoes a day submitted wrong (e.g. checked
  // in against the wrong date) without clearing each student one by one.
  // The affected-record count is derived straight from the already-loaded
  // `records` for the displayed month — no extra fetch needed, which is
  // also why the date picker is kept within that same month (see its
  // min/max below).
  const [showClearDayModal, setShowClearDayModal] = useState(false);
  // Second, stronger confirm step — this delete is permanent (unlike
  // withdrawing a student, there's no soft-delete/undo for it at all).
  const [clearDayFinalStep, setClearDayFinalStep] = useState(false);
  const [clearDayDate, setClearDayDate] = useState(todayDateString());
  const [clearDayApplying, setClearDayApplying] = useState(false);
  const [clearDayError, setClearDayError] = useState<string | null>(null);
  const [clearDayDone, setClearDayDone] = useState<number | null>(null);

  // Custom, per-class labels for the チェック1/2/3 header cells.
  const [checkLabels, setCheckLabels] = useState({
    check1Label: "",
    check2Label: "",
    check3Label: "",
  });
  const [savingLabelColumn, setSavingLabelColumn] = useState<string | null>(null);
  // Debounce timers so a label also saves while typing (not only on blur) —
  // otherwise typing then hitting refresh before clicking away loses the edit.
  const labelSaveTimers = useRef<
    Partial<Record<"check1Label" | "check2Label" | "check3Label", ReturnType<typeof setTimeout>>>
  >({});
  // Last value actually confirmed saved to the server — kept separate from
  // `checkLabels` (which updates on every keystroke) so "has this changed
  // since the last save?" doesn't just compare the live value to itself.
  const savedCheckLabelsRef = useRef({
    check1Label: "",
    check2Label: "",
    check3Label: "",
  });
  // Columns with an edit not yet confirmed saved — drives the "unsaved
  // changes, leave anyway?" browser confirm on refresh/close.
  const dirtyLabelColumnsRef = useRef<Set<string>>(new Set());

  const today = todayDateString();
  const yearMonth = `${year}-${pad2(month)}`;

  const load = useCallback(async () => {
    if (!selectedClass || isHeadcountClass) return;
    setLoading(true);
    setError(null);
    setSaveError(null);
    try {
      const [
        studentsRes,
        attendanceRes,
        settingsRes,
        checksRes,
        holidaysRes,
        overridesRes,
        reasonsRes,
        earliestRes,
      ] = await Promise.all([
        apiFetch(`/api/students?class=${encodeURIComponent(selectedClass)}`),
        apiFetch(
          `/api/attendance?class=${encodeURIComponent(selectedClass)}&month=${yearMonth}`
        ),
        apiFetch(
          `/api/class-settings?class=${encodeURIComponent(selectedClass)}&month=${yearMonth}`
        ),
        apiFetch(
          `/api/monthly-checks?class=${encodeURIComponent(selectedClass)}&month=${yearMonth}`
        ),
        apiFetch("/api/calendar/master"),
        apiFetch(`/api/calendar/class?class=${encodeURIComponent(selectedClass)}`),
        apiFetch("/api/absence-reasons"),
        apiFetch(
          `/api/attendance/earliest?class=${encodeURIComponent(selectedClass)}&fiscalYear=${yearMonthToFiscalYearStart(yearMonth)}`
        ),
      ]);
      setReasonOptions(reasonsRes.ok ? ((await reasonsRes.json()).reasons ?? []) : []);
      setEarliestRecordByStudent(
        earliestRes.ok
          ? new Map(Object.entries((await earliestRes.json()).earliest ?? {}))
          : new Map()
      );
      if (!studentsRes.ok || !attendanceRes.ok) throw new Error("failed");
      const studentsData = await studentsRes.json();
      const attendanceData = await attendanceRes.json();
      const loadedStudents: Student[] = studentsData.students ?? [];
      setStudents(loadedStudents);
      setRecords(attendanceData.records ?? []);
      setRemarks(
        Object.fromEntries(loadedStudents.map((s) => [s.studentId, s.remark ?? ""]))
      );
      const blankLabels = { check1Label: "", check2Label: "", check3Label: "" };
      const labels = settingsRes.ok
        ? ((await settingsRes.json()).labels ?? blankLabels)
        : blankLabels;
      setCheckLabels(labels);
      savedCheckLabelsRef.current = labels;
      dirtyLabelColumnsRef.current.clear();

      type MonthlyCheckRecord = { studentId: string; check1: boolean; check2: boolean; check3: boolean };
      const checks: MonthlyCheckRecord[] = checksRes.ok
        ? ((await checksRes.json()).checks ?? [])
        : [];
      setMonthlyChecks(
        Object.fromEntries(
          checks.map((c) => [c.studentId, { check1: c.check1, check2: c.check2, check3: c.check3 }])
        )
      );

      // Effective closed-dates for this class: start from Master holidays,
      // then apply this class's own overrides on top (may re-open a
      // Master holiday, or close an otherwise-normal day).
      type Holiday = { date: string };
      type Override = { date: string; isOpen: boolean };
      const holidayDates: Holiday[] = holidaysRes.ok
        ? ((await holidaysRes.json()).holidays ?? [])
        : [];
      const classOverrides: Override[] = overridesRes.ok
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
        setError(
          "データの取得に失敗しました。少し待ってからもう一度お試しください / Failed to load data — please wait a moment and try again"
        );
      }
    } finally {
      setLoading(false);
    }
  }, [selectedClass, yearMonth, isHeadcountClass]);

  const refreshAttendancePendingCount = useCallback(() => {
    setAttendancePendingCount(getQueue().length);
  }, []);

  const syncAttendancePending = useCallback(async () => {
    setAttendanceSyncing(true);
    try {
      await flushQueue();
    } finally {
      refreshAttendancePendingCount();
      setAttendanceSyncing(false);
    }
  }, [refreshAttendancePendingCount]);

  // Try to flush any queued offline attendance submissions on load and
  // whenever the device comes back online.
  useEffect(() => {
    refreshAttendancePendingCount();
    syncAttendancePending();
    window.addEventListener("online", syncAttendancePending);
    return () => window.removeEventListener("online", syncAttendancePending);
  }, [refreshAttendancePendingCount, syncAttendancePending]);

  async function loadAttendance(className: string, attendanceYearMonth: string, forDate: string) {
    setAttendanceLoading(true);
    setAttendanceError(null);
    const cacheKey = `yumego.studentsCache.${className}`;
    try {
      const [studentsRes, attendanceRes] = await Promise.all([
        apiFetch(`/api/students?class=${encodeURIComponent(className)}`),
        apiFetch(
          `/api/attendance?class=${encodeURIComponent(className)}&month=${attendanceYearMonth}`
        ),
      ]);
      if (!studentsRes.ok) throw new Error("failed");
      const data = await studentsRes.json();
      const loadedStudents: Student[] = data.students ?? [];
      setAttendanceStudents(loadedStudents);
      localStorage.setItem(cacheKey, JSON.stringify(loadedStudents));

      const attendanceRecords: AttendanceRecord[] = attendanceRes.ok
        ? ((await attendanceRes.json()).records ?? [])
        : [];
      attendanceMonthCacheRef.current = {
        className,
        yearMonth: attendanceYearMonth,
        records: attendanceRecords,
      };
      setAttendanceAbsences(computeExistingAbsences(attendanceRecords, forDate));
      setAttendanceSubmitted(false);
      setAttendanceQueuedOffline(false);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setAttendanceError("__SESSION_EXPIRED__");
      } else {
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
          setAttendanceStudents(JSON.parse(cached));
          setAttendanceAbsences(new Map());
          setAttendanceError(
            "オフラインです。前回保存した生徒一覧を表示しています / Offline — showing the last saved student list"
          );
        } else {
          setAttendanceError(
            "生徒一覧の取得に失敗しました。少し待ってからもう一度お試しください / Failed to load students — please wait a moment and try again"
          );
        }
      }
    } finally {
      setAttendanceLoading(false);
    }
  }

  useEffect(() => {
    if (!showAttendance || !selectedClass) return;
    const attendanceYearMonth = attendanceDate.slice(0, 7);
    const cached = attendanceMonthCacheRef.current;
    if (
      cached &&
      cached.className === selectedClass &&
      cached.yearMonth === attendanceYearMonth
    ) {
      setAttendanceAbsences(computeExistingAbsences(cached.records, attendanceDate));
      setAttendanceSubmitted(false);
      setAttendanceQueuedOffline(false);
      return;
    }
    loadAttendance(selectedClass, attendanceYearMonth, attendanceDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAttendance, selectedClass, attendanceDate]);

  function handleAttendanceStudentClick(studentId: string, label: string) {
    if (attendanceAbsences.has(studentId)) {
      // Already marked absent/late — tapping again undoes it back to
      // present immediately (no popup), since sometimes you know right away
      // you tapped the wrong thing.
      setAttendanceAbsences((prev) => {
        const next = new Map(prev);
        next.delete(studentId);
        return next;
      });
      return;
    }
    setAttendanceShowOtherInput(false);
    setAttendanceOtherText("");
    setAttendanceOtherStatus("absent");
    setAttendanceReasonPickerFor({ studentId, label });
  }

  function pickAttendanceReason(label: string, status: AbsenceBucket) {
    if (!attendanceReasonPickerFor) return;
    setAttendanceAbsences((prev) => {
      const next = new Map(prev);
      next.set(attendanceReasonPickerFor.studentId, { status, reason: label });
      return next;
    });
    setAttendanceReasonPickerFor(null);
  }

  function pickAttendanceLate() {
    if (!attendanceReasonPickerFor) return;
    setAttendanceAbsences((prev) => {
      const next = new Map(prev);
      next.set(attendanceReasonPickerFor.studentId, { status: "late", reason: "" });
      return next;
    });
    setAttendanceReasonPickerFor(null);
  }

  function pickAttendanceEarlyLeave() {
    if (!attendanceReasonPickerFor) return;
    setAttendanceAbsences((prev) => {
      const next = new Map(prev);
      next.set(attendanceReasonPickerFor.studentId, { status: "early_leave", reason: "" });
      return next;
    });
    setAttendanceReasonPickerFor(null);
  }

  function applyAttendanceOtherReason() {
    if (!attendanceReasonPickerFor || !attendanceOtherText.trim()) return;
    setAttendanceAbsences((prev) => {
      const next = new Map(prev);
      next.set(attendanceReasonPickerFor.studentId, {
        status: attendanceOtherStatus,
        reason: attendanceOtherText.trim(),
      });
      return next;
    });
    setAttendanceReasonPickerFor(null);
  }

  // A student whose enrollment window doesn't cover the day being taken
  // shouldn't be tappable here at all -- mirrors the monthly table's own
  // beforeStart/afterEnd rule (this grid just never had the equivalent
  // check, since it was ported from the old standalone /attendance page).
  const visibleAttendanceStudents = attendanceStudents.filter((s) => {
    if (s.startDate && attendanceDate < s.startDate) return false;
    if (s.endDate && attendanceDate > s.endDate) return false;
    return true;
  });

  async function handleAttendanceSubmit() {
    if (!selectedClass) return;
    setAttendanceSubmitting(true);
    setAttendanceError(null);
    setAttendanceSubmitFailed(null);
    setAttendanceSessionExpired(false);

    const attendanceRecords = visibleAttendanceStudents.map((s) => {
      const absence = attendanceAbsences.get(s.studentId);
      const status: AttendanceStatus = absence ? absence.status : "present";
      return { studentId: s.studentId, status, reason: absence?.reason ?? "" };
    });
    const payload = { date: attendanceDate, className: selectedClass, records: attendanceRecords };

    // Optimistically merge into the monthly table's own `records` state
    // right away, regardless of whether this date is today or a backfill
    // -- same splice-and-append pattern applyEdit already uses for
    // single-cell edits. This is what actually makes the table correct
    // the instant you look at it: waiting on a fresh GET right after the
    // write can occasionally still see the pre-write data for a moment,
    // and a backfilled date never even triggers a refetch on its own.
    const mergeIntoRecords = () => {
      setRecords((prev) => {
        const touchedIds = new Set(attendanceRecords.map((r) => r.studentId));
        const others = prev.filter(
          (r) => !(r.date === attendanceDate && touchedIds.has(r.studentId))
        );
        return [...others, ...attendanceRecords.map((r) => ({ date: attendanceDate, ...r }))];
      });
    };

    try {
      let res: Response;
      try {
        res = await apiFetch("/api/attendance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        if (err instanceof SessionExpiredError) {
          // Login expired: the request was turned away before anything was
          // saved. Keep the teacher's input on this device -- the queue is
          // sent automatically when the dashboard loads after logging in
          // again -- and say so plainly in the popup.
          enqueue(payload);
          refreshAttendancePendingCount();
          setAttendanceSessionExpired(true);
          return;
        }
        throw new Error("offline"); // never reached the server -> handled below
      }
      if (!res.ok) {
        // The server WAS reached and said no (e.g. Google Sheets quota or a
        // server error). Queuing this as "offline" told teachers it was
        // saved when it wasn't -- instead keep the popup open, show that
        // nothing was recorded, and let them send again. The table and
        // cache are left untouched since nothing changed on the server.
        setAttendanceSubmitFailed(
          `保存できませんでした（エラー ${res.status}）。まだ記録されていません。少し待ってから「もう一度送信」を押してください / Not saved (error ${res.status}). Nothing has been recorded yet — wait a moment and press "Try again".`
        );
        return;
      }
      mergeIntoRecords();
      patchAttendanceCache(selectedClass, attendanceDate, attendanceRecords);
      setAttendanceSubmitted(true);
      setAttendanceQueuedOffline(false);
      setAttendanceShowConfirmModal(false);
      // For today, close the overlay straight away as before. For a
      // backfilled past date, stay put so ◀ can keep walking back through
      // other missed days without re-opening this each time.
      if (attendanceDate === today) {
        setShowAttendance(false);
        load(); // background reconciliation -- the merge above already updated the table
      }
    } catch {
      // Network failure only (offline / the request never reached the
      // server) — save it locally and retry automatically once the
      // connection returns. Server-side errors are handled above instead.
      enqueue(payload);
      refreshAttendancePendingCount();
      mergeIntoRecords();
      patchAttendanceCache(selectedClass, attendanceDate, attendanceRecords);
      setAttendanceSubmitted(true);
      setAttendanceQueuedOffline(true);
      setAttendanceShowConfirmModal(false);
      if (attendanceDate === today) {
        setShowAttendance(false);
        load();
      }
    } finally {
      setAttendanceSubmitting(false);
    }
  }

  async function handleRemarkBlur(studentId: string, value: string) {
    const original = students.find((s) => s.studentId === studentId)?.remark ?? "";
    if (value === original) return;

    setSavingRemarkId(studentId);
    setSaveError(null);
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
      setSaveError("備考の保存に失敗しました / Failed to save note");
      setRemarks((prev) => ({ ...prev, [studentId]: original }));
    } finally {
      setSavingRemarkId(null);
    }
  }

  async function toggleCheck(studentId: string, column: "check1" | "check2" | "check3") {
    if (!selectedClass) return;
    const student = students.find((s) => s.studentId === studentId);
    const current = monthlyChecks[studentId]?.[column] ?? false;
    const next = !current;

    if (!next && student) {
      const label = student.nameEnglish || student.nameKanji;
      const columnLabel =
        checkLabels[`${column}Label` as const] ||
        { check1: "チェック1", check2: "チェック2", check3: "チェック3" }[column];
      showToast(`${label}：「${columnLabel}」のチェックを外しました`);
    }

    // optimistic update
    setMonthlyChecks((prev) => ({
      ...prev,
      [studentId]: {
        check1: prev[studentId]?.check1 ?? false,
        check2: prev[studentId]?.check2 ?? false,
        check3: prev[studentId]?.check3 ?? false,
        [column]: next,
      },
    }));

    try {
      const res = await fetch("/api/monthly-checks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ className: selectedClass, month: yearMonth, studentId, column, value: next }),
      });
      if (!res.ok) throw new Error("failed");
    } catch {
      setSaveError("チェックの保存に失敗しました / Failed to save checkbox");
      setMonthlyChecks((prev) => ({
        ...prev,
        [studentId]: {
          check1: prev[studentId]?.check1 ?? false,
          check2: prev[studentId]?.check2 ?? false,
          check3: prev[studentId]?.check3 ?? false,
          [column]: current,
        },
      }));
    }
  }

  async function handleCheckLabelBlur(
    column: "check1Label" | "check2Label" | "check3Label",
    value: string
  ) {
    // A debounced auto-save may already be scheduled for this column —
    // cancel it since we're about to save (or already up to date) now.
    if (labelSaveTimers.current[column]) {
      clearTimeout(labelSaveTimers.current[column]);
      delete labelSaveTimers.current[column];
    }

    if (!selectedClass) return;
    // Compare against the last *saved* value, not the live `checkLabels`
    // state — that state is mutated on every keystroke, so comparing
    // against it would always look "unchanged" and skip the save.
    const original = savedCheckLabelsRef.current[column];
    if (value === original) {
      dirtyLabelColumnsRef.current.delete(column);
      return;
    }

    setSavingLabelColumn(column);
    setSaveError(null);
    try {
      const res = await fetch("/api/class-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ className: selectedClass, month: yearMonth, column, label: value }),
      });
      if (!res.ok) throw new Error("failed");
      savedCheckLabelsRef.current = { ...savedCheckLabelsRef.current, [column]: value };
      setCheckLabels((prev) => ({ ...prev, [column]: value }));
      dirtyLabelColumnsRef.current.delete(column);
    } catch {
      setSaveError("見出しの保存に失敗しました / Failed to save header label");
      // leave the column marked dirty — the next blur/retry will try again,
      // and beforeunload will keep warning before it's actually saved
    } finally {
      setSavingLabelColumn(null);
    }
  }

  // Save shortly after typing stops, so an edit isn't lost if the user
  // refreshes or navigates away before ever blurring the field.
  function scheduleLabelSave(
    column: "check1Label" | "check2Label" | "check3Label",
    value: string
  ) {
    if (labelSaveTimers.current[column]) {
      clearTimeout(labelSaveTimers.current[column]);
    }
    labelSaveTimers.current[column] = setTimeout(() => {
      delete labelSaveTimers.current[column];
      handleCheckLabelBlur(column, value);
    }, 800);
  }

  function handleLabelChange(
    column: "check1Label" | "check2Label" | "check3Label",
    value: string
  ) {
    setCheckLabels((prev) => ({ ...prev, [column]: value }));
    dirtyLabelColumnsRef.current.add(column);
    scheduleLabelSave(column, value);
  }

  // Switching class (or leaving the page) should never let a pending
  // debounced save from the previous class land against the new one.
  useEffect(() => {
    return () => {
      Object.values(labelSaveTimers.current).forEach((t) => clearTimeout(t));
      labelSaveTimers.current = {};
      dirtyLabelColumnsRef.current.clear();
    };
  }, [selectedClass]);

  // Warn before leaving/refreshing if a label edit hasn't been confirmed
  // saved yet (native browser confirm dialog — the exact text is set by
  // the browser itself, not customizable, but it does block the navigation
  // until the user confirms).
  useEffect(() => {
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      if (dirtyLabelColumnsRef.current.size > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    if (!selectedClass) {
      router.replace("/");
      return;
    }
    load();
  }, [loaded, selectedClass, router, load]);

  function goPrevMonth() {
    if (month === 1) {
      setYear((y) => y - 1);
      setMonth(12);
    } else {
      setMonth((m) => m - 1);
    }
  }

  function goNextMonth() {
    if (month === 12) {
      setYear((y) => y + 1);
      setMonth(1);
    } else {
      setMonth((m) => m + 1);
    }
  }

  function openEditor(
    studentId: string,
    studentLabel: string,
    date: string,
    currentStatus: AttendanceStatus | null,
    currentReason: string
  ) {
    setShowOtherInput(false);
    setOtherText("");
    setOtherStatus("absent");
    setEditingCell({ studentId, studentLabel, date, currentStatus, currentReason });
  }

  async function applyEdit(next: AttendanceStatus | null, reason: string = "") {
    if (!selectedClass || !editingCell) return;
    const { studentId, date, currentStatus, currentReason } = editingCell;
    const key = `${studentId}|${date}`;

    // Confirm before actually overwriting a cell that already had a
    // different value — prevents a stray/accidental tap from silently
    // changing real attendance data. Setting a still-blank cell, or
    // re-picking the same value it already had, needs no confirmation.
    const isRealChange = next !== currentStatus || reason !== currentReason;
    if (currentStatus !== null && isRealChange) {
      const fromLabel = statusChangeLabel(currentStatus, currentReason);
      const toLabel = statusChangeLabel(next, reason);
      if (
        !window.confirm(
          `${editingCell.studentLabel}　${date}\n「${fromLabel}」から「${toLabel}」に変更しますか？\n\nChange from "${fromLabel}" to "${toLabel}"?`
        )
      ) {
        return; // leave the popup open so they can pick again
      }
    }

    setEditingCell(null);

    // optimistic update
    const previous = records;
    setRecords((prev) => {
      const others = prev.filter(
        (r) => !(r.studentId === studentId && r.date === date)
      );
      return next === null
        ? others
        : [...others, { date, studentId, status: next, reason }];
    });
    setSavingKey(key);
    setSaveError(null);

    try {
      const res = await fetch("/api/attendance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, className: selectedClass, studentId, status: next, reason }),
      });
      if (!res.ok) throw new Error("failed");
      if (next === null) patchAttendanceCache(selectedClass, date, [], [studentId]);
      else patchAttendanceCache(selectedClass, date, [{ studentId, status: next, reason }]);
    } catch {
      setRecords(previous); // revert
      setSaveError("修正の保存に失敗しました。もう一度お試しください / Failed to save the correction, please try again");
    } finally {
      setSavingKey(null);
    }
  }

  function openBulkModal() {
    setBulkStudentId(students[0]?.studentId ?? "");
    setBulkStartDate(today);
    setBulkEndDate(today);
    setBulkShowOtherInput(false);
    setBulkOtherText("");
    setBulkOtherStatus("absent");
    setBulkError(null);
    setBulkPending(null);
    setShowBulkModal(true);
  }

  function openClearDayModal() {
    // Default to today if it falls within the month currently on screen,
    // otherwise the 1st of that month — the date picker is kept within
    // this same month (see its min/max) since the affected-record count
    // is derived from the month's already-loaded `records`, not a fetch.
    setClearDayDate(yearMonth === today.slice(0, 7) ? today : `${yearMonth}-01`);
    setClearDayFinalStep(false);
    setClearDayError(null);
    setClearDayDone(null);
    setShowClearDayModal(true);
  }

  async function handleClearDay() {
    if (!selectedClass) return;
    setClearDayApplying(true);
    setClearDayError(null);
    try {
      const res = await fetch(
        `/api/attendance?class=${encodeURIComponent(selectedClass)}&date=${clearDayDate}`,
        { method: "DELETE" }
      );
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      setClearDayDone(data.count ?? 0);
      invalidateAttendanceCache();
      await load();
    } catch {
      setClearDayError("削除に失敗しました / Failed to delete");
    } finally {
      setClearDayApplying(false);
    }
  }

  // Tapping a status button doesn't save anything yet — it just moves to
  // a confirmation screen showing who/when/what before writing anything.
  function selectBulkChoice(status: AttendanceStatus, reason: string, displayLabel: string) {
    if (bulkEndDate < bulkStartDate) {
      setBulkError("終了日は開始日より後にしてください / End date must be after the start date");
      return;
    }
    const bulkStudent = students.find((s) => s.studentId === bulkStudentId);
    const bulkStudentStart = bulkStudent?.startDate ?? "";
    const bulkStudentEnd = bulkStudent?.endDate ?? "";
    if (eligibleWeekdayRange(bulkStartDate, bulkEndDate, bulkStudentStart, bulkStudentEnd).length === 0) {
      setBulkError(
        (bulkStudentStart || bulkStudentEnd) && weekdayRange(bulkStartDate, bulkEndDate).length > 0
          ? "この期間はすべて在籍期間外です（入園日より前、または退園日より後）/ This whole range falls outside the student's enrollment (before their start date, or after their end date)"
          : "平日が含まれていません / No weekdays in this range"
      );
      return;
    }
    setBulkError(null);
    setBulkPending({ status, reason, displayLabel });
  }

  async function confirmBulk() {
    if (!selectedClass || !bulkStudentId || !bulkPending) return;
    const { status, reason } = bulkPending;

    const bulkStudent = students.find((s) => s.studentId === bulkStudentId);
    const dates = eligibleWeekdayRange(
      bulkStartDate,
      bulkEndDate,
      bulkStudent?.startDate ?? "",
      bulkStudent?.endDate ?? ""
    );
    if (dates.length === 0) {
      setBulkError("平日が含まれていません / No weekdays in this range");
      return;
    }

    setBulkApplying(true);
    setBulkError(null);
    setBulkProgress({ done: 0, total: dates.length });

    let failures = 0;
    for (let i = 0; i < dates.length; i++) {
      try {
        const res = await fetch("/api/attendance", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            date: dates[i],
            className: selectedClass,
            studentId: bulkStudentId,
            status,
            reason,
          }),
        });
        if (!res.ok) failures++;
      } catch {
        failures++;
      }
      setBulkProgress({ done: i + 1, total: dates.length });
      if (i < dates.length - 1) await sleep(350); // pace requests to stay under quota
    }

    setBulkApplying(false);
    setBulkProgress(null);
    invalidateAttendanceCache();

    if (failures > 0) {
      setBulkError(
        `${failures}件の登録に失敗しました。もう一度お試しください / ${failures} entries failed, please try again`
      );
    } else {
      setShowBulkModal(false);
      setBulkPending(null);
    }
    await load(); // refresh the grid with whatever succeeded
  }

  if (!loaded || !selectedClass) return null;

  if (isHeadcountClass) {
    return <HeadcountDashboard className={selectedClass} extraClassEnNames={extraClassEnNames} />;
  }

  // Eligible day count for the 期間で登録 confirmation screen -- recomputed
  // from current state each render, same as everything else below.
  const bulkModalStudent = students.find((s) => s.studentId === bulkStudentId);
  const bulkEligibleDayCount = eligibleWeekdayRange(
    bulkStartDate,
    bulkEndDate,
    bulkModalStudent?.startDate ?? "",
    bulkModalStudent?.endDate ?? ""
  ).length;

  // 専門コーチ (and the Reset button on 生徒管理) are scoped to the
  // 長/中/少 grade continuum — 小学生 classes don't have a grade row there,
  // so hide the button rather than let it silently bounce back from a
  // dead-end redirect.
  const hasBranchGrade = classNameToBranchGrade(selectedClass) !== null;

  const numDays = daysInMonth(year, month);
  const dayNumbers = Array.from({ length: numDays }, (_, i) => i + 1);

  // studentId -> startDate ("" if none) -- a record dated before a
  // student's own startDate is treated as if it doesn't exist at all
  // (hidden from the grid, excluded from every count below), even though
  // the row itself stays in the sheet untouched. See Student.startDate.
  const startDateByStudent = new Map(students.map((s) => [s.studentId, s.startDate]));
  // studentId -> endDate ("" if none) -- same idea, at the other end: a
  // record dated after a student's own endDate (their last enrolled day)
  // is treated as if it doesn't exist. See Student.endDate.
  const endDateByStudent = new Map(students.map((s) => [s.studentId, s.endDate]));

  // recordMap[studentId][day] = status, reasonMap[studentId][day] = reason.
  // Both keyed by day (not just pushed from the raw records array) so a
  // stray duplicate row for the same day only ever counts once — matching
  // what's actually shown in that day's cell.
  const recordMap = new Map<string, Map<number, AttendanceStatus>>();
  const reasonMap = new Map<string, Map<number, string>>();
  for (const r of records) {
    const start = startDateByStudent.get(r.studentId);
    if (start && r.date < start) continue; // before this student's start date
    const end = endDateByStudent.get(r.studentId);
    if (end && r.date > end) continue; // after this student's end date
    const day = Number(r.date.slice(8, 10));
    if (!recordMap.has(r.studentId)) recordMap.set(r.studentId, new Map());
    recordMap.get(r.studentId)!.set(day, r.status);
    if (r.reason) {
      if (!reasonMap.has(r.studentId)) reasonMap.set(r.studentId, new Map());
      reasonMap.get(r.studentId)!.set(day, r.reason);
    }
  }

  // reasonCountMap[studentId] = "reason label" -> number of days that month
  const reasonCountMap = new Map<string, Map<string, number>>();
  for (const [studentId, dayReasons] of reasonMap) {
    const counts = new Map<string, number>();
    for (const reason of dayReasons.values()) {
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    reasonCountMap.set(studentId, counts);
  }

  // how many students were present (出/遅/早) on each day of the month
  const dailyPresentCounts = dayNumbers.map((day) => {
    let count = 0;
    for (const dayMap of recordMap.values()) {
      const status = dayMap.get(day);
      if (status && countsAsPresent(status)) count++;
    }
    return count;
  });

  return (
    <main className="min-h-screen p-4 sm:p-6 flex flex-col gap-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold">{selectedClass}</h1>
          <p className="text-xs text-gray-400">
            {classNameToEnglish(selectedClass, extraClassEnNames)}
          </p>
          {/* Always rendered (invisible until known / when unset) so the
              header doesn't jump once the teacher list arrives. */}
          <p
            className={`text-sm font-semibold text-gray-700 ${
              classTeachers[selectedClass] ? "" : "invisible"
            }`}
          >
            👩‍🏫 担任 {classTeachers[selectedClass] || "—"}
            <span className="ml-1 text-xs font-normal text-gray-400">Class teacher</span>
          </p>
          <p className="text-sm text-gray-500">
            出席簿
            <span className="ml-1 text-xs text-gray-400">Attendance Register</span>
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap ml-auto">
          {!showAttendance ? (
            <>
              <Link
                href="/students"
                className="rounded-full bg-gray-100 text-gray-600 px-5 py-2.5 font-semibold text-sm"
              >
                🧒 生徒管理
                <span className="block text-[10px] font-normal opacity-70">
                  Manage Students
                </span>
              </Link>
              <Link
                href={`/dashboard/summary?fiscalYear=${yearMonthToFiscalYearStart(yearMonth)}`}
                className="rounded-full bg-gray-100 text-gray-600 px-5 py-2.5 font-semibold text-sm"
              >
                📈 年間まとめ
                <span className="block text-[10px] font-normal opacity-70">Annual Summary</span>
              </Link>
              {hasBranchGrade && (
                <Link
                  href="/dashboard/specialist"
                  className="rounded-full bg-gray-100 text-gray-600 px-5 py-2.5 font-semibold text-sm"
                >
                  🏅 専門コーチ
                  <span className="block text-[10px] font-normal opacity-70">
                    Specialist Coach
                  </span>
                </Link>
              )}
              <Link
                href="/dashboard/calendar"
                className="rounded-full bg-gray-100 text-gray-600 px-5 py-2.5 font-semibold text-sm"
              >
                📅 カレンダー管理
                <span className="block text-[10px] font-normal opacity-70">
                  Calendar Management
                </span>
              </Link>
              <button
                onClick={() => {
                  setAttendanceDate(today);
                  setShowAttendance(true);
                }}
                className="rounded-full bg-green-600 text-white px-5 py-2.5 font-semibold text-sm"
              >
                ✅ 出席確認
                <span className="block text-[10px] font-normal opacity-70">
                  Take Attendance
                </span>
              </button>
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
                  (window.location.href = `/api/export/monthly?class=${encodeURIComponent(
                    selectedClass
                  )}&month=${yearMonth}`)
                }
                className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center shrink-0"
                aria-label="Excelエクスポート / Excel Export"
              >
                📊
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => setShowAttendance(false)}
                className="rounded-full bg-gray-100 text-gray-600 px-5 py-2.5 font-semibold text-sm"
              >
                ← 出席簿に戻る
                <span className="block text-[10px] font-normal opacity-70">Back to attendance</span>
              </button>
              <Link
                href="/"
                className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center shrink-0"
                aria-label="トップページ / Home"
              >
                🏠
              </Link>
            </>
          )}
        </div>
      </div>

      {!showAttendance && (
      <>
      <div className="flex items-center justify-center gap-4 print:hidden">
        <button
          onClick={goPrevMonth}
          className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
          aria-label="前の月 / Previous month"
        >
          ◀
        </button>
        <p className="text-lg font-bold w-32 text-center">
          {year}年{month}月
        </p>
        <button
          onClick={goNextMonth}
          className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
          aria-label="次の月 / Next month"
        >
          ▶
        </button>
      </div>

      <p className="text-lg font-bold text-center hidden print:block">
        {year}年{month}月
      </p>

      <p className="text-xs text-gray-400 text-center print:hidden">
        過去の日付、または登録済みの未来日のマスをタップすると修正メニューが開きます（出/欠/遅/早/出停）
        <span className="block">
          Tap a past date, or a future date that already has data, to open the edit menu
        </span>
      </p>

      <div className="flex items-center justify-center gap-3 print:hidden">
        <button
          onClick={openBulkModal}
          className="rounded-full border border-purple-400 text-purple-800 bg-purple-50 px-5 py-2 text-sm font-semibold"
        >
          📅 期間で登録（未来日もOK）
          <span className="block text-[10px] font-normal opacity-70">
            Register a date range (future dates OK)
          </span>
        </button>
        <button
          onClick={openClearDayModal}
          className="rounded-full border border-red-300 text-red-600 bg-red-50 px-5 py-2 text-sm font-semibold"
        >
          🗑 特定の日を削除
          <span className="block text-[10px] font-normal opacity-70">
            Delete everyone's record for one day
          </span>
        </button>
      </div>

      {error && (
        <div className="flex flex-col items-center gap-2 print:hidden">
          <p className="text-red-600 text-sm text-center">
            {error === "__SESSION_EXPIRED__"
              ? "セッションの有効期限が切れました / Your session has expired"
              : error}
          </p>
          <button
            onClick={error === "__SESSION_EXPIRED__" ? () => window.location.reload() : () => load()}
            className="rounded-full bg-blue-600 hover:bg-blue-700 text-white px-8 py-4 text-base font-semibold"
          >
            {error === "__SESSION_EXPIRED__" ? "🔄 ページを再読み込み" : "🔄 再読み込み"}
            <span className="block text-xs font-normal opacity-80">
              {error === "__SESSION_EXPIRED__" ? "Reload page" : "Retry"}
            </span>
          </button>
        </div>
      )}

      {saveError && !error && (
        <div
          role="alert"
          className="mx-auto flex max-w-3xl items-start gap-3 rounded-xl border-2 border-red-400 bg-red-50 px-4 py-3 text-sm text-red-800 print:hidden"
        >
          <p className="flex-1 font-semibold">
            ⚠ {saveError}
            <span className="block mt-0.5 font-normal text-red-700">
              この変更は保存されていません。ほかの記録はそのままです / This change was not saved. Everything else is unchanged.
            </span>
          </p>
          <button
            onClick={() => setSaveError(null)}
            className="shrink-0 rounded-full border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            閉じる / Close
          </button>
        </div>
      )}

      {loading ? (
        <div className="relative">
          <SkeletonBlock />
          <SlowLoadNotice />
        </div>
      ) : error ? null : students.length === 0 ? (
        <p className="text-gray-500 text-sm text-center">
          このクラスにはまだ生徒が登録されていません
          <span className="block text-xs">No students registered in this class yet</span>
        </p>
      ) : (
        <div className="overflow-x-auto border border-gray-300 rounded-xl">
          <table className="text-sm border-collapse min-w-max print-table-monthly">
            <thead>
              <tr>
                <th
                  colSpan={2}
                  className="sticky left-0 bg-gray-100 border border-gray-300 px-2 py-1 text-right text-xs font-normal text-gray-500 whitespace-nowrap z-10"
                >
                  出席人数
                  <span className="block text-[9px]">Daily count</span>
                </th>
                {dailyPresentCounts.map((count, idx) => (
                  <th
                    key={dayNumbers[idx]}
                    className="border border-gray-300 text-center text-xs font-normal bg-gray-50 text-gray-600"
                  >
                    {count > 0 ? count : ""}
                  </th>
                ))}
                <th colSpan={8} className="border border-gray-300 bg-gray-50" />
              </tr>
              <tr>
                <th className="sticky left-0 bg-gray-100 border border-gray-300 px-2 py-1 text-center whitespace-nowrap z-10 w-8">
                  #
                </th>
                <th className="sticky left-8 bg-gray-100 border border-gray-300 px-3 py-1 text-left whitespace-nowrap z-10">
                  名前
                  <span className="block text-[9px] font-normal text-gray-400">Name</span>
                </th>
                {dayNumbers.map((day) => {
                  const dow = new Date(year, month - 1, day).getDay();
                  return (
                    <th
                      key={day}
                      className={`border border-gray-300 px-2 py-1 text-center w-9 ${weekendHeaderClasses(dow)}`}
                    >
                      <div>{day}</div>
                      <div className="text-[10px] font-normal">
                        {WEEKDAY_LABELS[dow]}
                      </div>
                    </th>
                  );
                })}
                <th className="border border-gray-300 px-2 py-2 bg-green-50 text-green-800 w-10">
                  出
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-red-50 text-red-700 w-10 whitespace-nowrap">
                  欠
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-red-50/40 text-red-700 whitespace-nowrap">
                  欠席理由
                  <span className="block text-[9px] font-normal">Absence Reason</span>
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-blue-50 text-blue-800 w-14 whitespace-nowrap">
                  登園日数
                  <span className="block text-[9px] font-normal">Days enrolled</span>
                </th>
                <th className="border border-gray-300 px-1 py-1 bg-cyan-100 text-cyan-800 w-14">
                  <input
                    type="text"
                    value={checkLabels.check1Label}
                    placeholder="未設定 / Not set"
                    disabled={savingLabelColumn === "check1Label"}
                    onChange={(e) => handleLabelChange("check1Label", e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    onBlur={(e) => handleCheckLabelBlur("check1Label", e.target.value)}
                    className="w-full bg-transparent text-center text-cyan-800 placeholder-cyan-500/70 outline-none focus:bg-white/60 rounded px-0.5"
                  />
                </th>
                <th className="border border-gray-300 px-1 py-1 bg-pink-100 text-pink-800 w-14">
                  <input
                    type="text"
                    value={checkLabels.check2Label}
                    placeholder="未設定 / Not set"
                    disabled={savingLabelColumn === "check2Label"}
                    onChange={(e) => handleLabelChange("check2Label", e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    onBlur={(e) => handleCheckLabelBlur("check2Label", e.target.value)}
                    className="w-full bg-transparent text-center text-pink-800 placeholder-pink-500/70 outline-none focus:bg-white/60 rounded px-0.5"
                  />
                </th>
                <th className="border border-gray-300 px-1 py-1 bg-lime-100 text-lime-800 w-14">
                  <input
                    type="text"
                    value={checkLabels.check3Label}
                    placeholder="未設定 / Not set"
                    disabled={savingLabelColumn === "check3Label"}
                    onChange={(e) => handleLabelChange("check3Label", e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    onBlur={(e) => handleCheckLabelBlur("check3Label", e.target.value)}
                    className="w-full bg-transparent text-center text-lime-800 placeholder-lime-600/70 outline-none focus:bg-white/60 rounded px-0.5"
                  />
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-gray-50 text-gray-700 w-40 whitespace-nowrap">
                  備考
                  <span className="block text-[9px] font-normal text-gray-400">Notes</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {students.map((s, i) => {
                const dayMap = recordMap.get(s.studentId) ?? new Map<number, AttendanceStatus>();
                let presentCount = 0;
                let absentCount = 0;
                for (const status of dayMap.values()) {
                  if (countsAsPresent(status)) presentCount++;
                  else absentCount++;
                }
                const label = s.nameEnglish || s.nameKanji;
                const reasonCounts = reasonCountMap.get(s.studentId);
                const reasonSummary = reasonCounts
                  ? Array.from(reasonCounts.entries())
                      .map(([reason, count]) => `${reason} ${count}`)
                      .join(", ")
                  : "";

                // 登園日数 -- school days only (weekdayRange already skips
                // Sat/Sun; closedDates excludes holidays too, same merged
                // Set the day-cells already use for showHolidayDefault
                // below). Falls back to this student's earliest attendance
                // record for the whole fiscal year when startDate isn't set
                // yet -- a stable date, not re-detected per month.
                const effectiveStart = s.startDate || earliestRecordByStudent.get(s.studentId);
                let enrolledDays: number | null = null;
                if (effectiveStart) {
                  const monthStart = `${year}-${pad2(month)}-01`;
                  const monthEnd = `${year}-${pad2(month)}-${pad2(numDays)}`;
                  const rangeStart = effectiveStart > monthStart ? effectiveStart : monthStart;
                  let rangeEnd = monthEnd;
                  if (s.endDate && s.endDate < rangeEnd) rangeEnd = s.endDate;
                  enrolledDays =
                    rangeStart <= rangeEnd
                      ? weekdayRange(rangeStart, rangeEnd).filter((d) => !closedDates.has(d)).length +
                        weekendRange(rangeStart, rangeEnd).filter(
                          (d) => !closedDates.has(d) && dayMap.has(Number(d.slice(8, 10)))
                        ).length
                      : 0;
                }

                return (
                  <tr key={s.studentId} className={i % 2 === 1 ? "bg-gray-50/50" : ""}>
                    <td
                      className={`sticky left-0 border border-gray-300 px-2 py-1 text-center text-gray-500 ${
                        i % 2 === 1 ? "bg-gray-50" : "bg-white"
                      }`}
                    >
                      {i + 1}
                    </td>
                    <td
                      className={`sticky left-8 border border-gray-300 px-3 py-1 whitespace-nowrap leading-tight ${
                        i % 2 === 1 ? "bg-gray-50" : "bg-white"
                      }`}
                    >
                      {s.nameKanji}
                      {s.nameEnglish && (
                        <span className="block text-[10px] text-gray-400">
                          {s.nameEnglish}
                        </span>
                      )}
                    </td>
                    {dayNumbers.map((day) => {
                      const dow = new Date(year, month - 1, day).getDay();
                      const status = dayMap.get(day);
                      const reason = reasonMap.get(s.studentId)?.get(day) ?? "";
                      const display = status ? STATUS_DISPLAY[status] : null;
                      const date = `${year}-${pad2(month)}-${pad2(day)}`;
                      // A still-blank cell on a day this class's calendar
                      // says is closed shows 祝 as a reference default —
                      // not a real record, so tapping it still opens the
                      // normal editor and picking a status (e.g. 出 for a
                      // special class) overrides it for just this student.
                      const showHolidayDefault = !status && closedDates.has(date);
                      const isFuture = date > today;
                      // Before this student's own start date, attendance
                      // simply isn't possible -- always locked, regardless
                      // of past/future, and any stray legacy record for it
                      // was already excluded from recordMap above so it
                      // never shows here either (see startDateByStudent).
                      const beforeStart = !!(s.startDate && date < s.startDate);
                      // Same idea at the other end -- after this student's
                      // last enrolled day (inclusive), attendance isn't
                      // possible either. See endDateByStudent above.
                      const afterEnd = !!(s.endDate && date > s.endDate);
                      // Blank future days are locked (use 期間で登録 instead)
                      // to avoid casual future taps, but a future day that
                      // already has data (e.g. a mistaken bulk entry) can
                      // still be tapped open to fix or clear it.
                      const isLocked = (isFuture && !status) || beforeStart || afterEnd;
                      const key = `${s.studentId}|${date}`;
                      const isSaving = savingKey === key;

                      return (
                        <td
                          key={day}
                          onClick={
                            isLocked
                              ? undefined
                              : () =>
                                  openEditor(
                                    s.studentId,
                                    label,
                                    date,
                                    status ?? null,
                                    reason
                                  )
                          }
                          title={
                            beforeStart
                              ? "入園日より前 / Before start date"
                              : afterEnd
                              ? "退園日より後 / After end date"
                              : undefined
                          }
                          className={`text-center border border-gray-300 py-1 select-none ${
                            // Weekend color always wins, even on a locked
                            // (before-start/after-end) cell -- 土/日 stay
                            // visually recognizable as weekends either way,
                            // gray only applies to locked weekdays.
                            weekendCellClasses(dow) ||
                            (beforeStart || afterEnd ? "bg-gray-100" : "")
                          } ${
                            isLocked
                              ? ""
                              : "cursor-pointer hover:bg-blue-50 active:bg-blue-100"
                          }`}
                        >
                          {isSaving ? (
                            <span className="text-gray-300">…</span>
                          ) : display ? (
                            <span className={`font-bold ${display.className}`}>
                              {display.label}
                            </span>
                          ) : showHolidayDefault ? (
                            <span className="text-purple-400 text-xs">祝</span>
                          ) : (
                            ""
                          )}
                        </td>
                      );
                    })}
                    <td className="text-center border border-gray-300 font-semibold text-green-700">
                      {presentCount}
                    </td>
                    <td className="text-center border border-gray-300 font-semibold text-red-600">
                      {absentCount}
                    </td>
                    <td className="border border-gray-300 px-2 py-1 text-xs text-gray-600 whitespace-nowrap">
                      {reasonSummary}
                    </td>
                    <td className="text-center border border-gray-300 font-semibold text-blue-700">
                      {enrolledDays !== null ? enrolledDays : "-"}
                    </td>
                    <td className="text-center border border-gray-300 bg-cyan-50/40">
                      <input
                        type="checkbox"
                        checked={monthlyChecks[s.studentId]?.check1 ?? false}
                        onChange={() => toggleCheck(s.studentId, "check1")}
                        className="w-4 h-4 accent-cyan-600 cursor-pointer"
                      />
                    </td>
                    <td className="text-center border border-gray-300 bg-pink-50/40">
                      <input
                        type="checkbox"
                        checked={monthlyChecks[s.studentId]?.check2 ?? false}
                        onChange={() => toggleCheck(s.studentId, "check2")}
                        className="w-4 h-4 accent-pink-600 cursor-pointer"
                      />
                    </td>
                    <td className="text-center border border-gray-300 bg-lime-50/40">
                      <input
                        type="checkbox"
                        checked={monthlyChecks[s.studentId]?.check3 ?? false}
                        onChange={() => toggleCheck(s.studentId, "check3")}
                        className="w-4 h-4 accent-lime-600 cursor-pointer"
                      />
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
      </>
      )}

      {showAttendance && (
        <>
          <div className="flex items-center justify-center gap-4">
            <button
              onClick={() => setAttendanceDate((d) => addDays(d, -1))}
              className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
              aria-label="前日 / Previous day"
            >
              ◀
            </button>
            <div className="flex flex-col items-center">
              {/* The date is also a picker, so backfilling a day months ago
                  doesn't take dozens of ◀ taps. The invisible native input
                  sits on top: phones open their own calendar on tap, and
                  showPicker() does the same on desktop. */}
              <div className="relative w-60 flex items-center justify-center gap-2 rounded-full border border-gray-300 bg-white px-4 py-1 focus-within:ring-2 focus-within:ring-blue-500">
                <span aria-hidden="true">📅</span>
                <span className="text-lg font-bold">{formatDateLabel(attendanceDate)}</span>
                <input
                  type="date"
                  aria-label="日付を選ぶ / Choose a date"
                  value={attendanceDate}
                  max={today}
                  onClick={(e) => {
                    try {
                      e.currentTarget.showPicker();
                    } catch {
                      // older browsers: the input still works on its own
                    }
                  }}
                  onChange={(e) => {
                    const picked = e.target.value;
                    // ignore "cleared", half-typed years and future days
                    // (some phones don't enforce max)
                    if (picked >= "2020-01-01" && picked <= today) setAttendanceDate(picked);
                  }}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </div>
              <button
                onClick={() => setAttendanceDate(today)}
                tabIndex={attendanceDate === today ? -1 : 0}
                className={`text-xs text-blue-600 underline ${
                  attendanceDate === today ? "invisible" : ""
                }`}
              >
                今日に戻る / Back to today
              </button>
            </div>
            <button
              onClick={() => setAttendanceDate((d) => (d < today ? addDays(d, 1) : d))}
              disabled={attendanceDate === today}
              className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center disabled:opacity-30"
              aria-label="翌日 / Next day"
            >
              ▶
            </button>
          </div>

          {attendanceDate !== today && (
            <div className="bg-orange-50 border border-orange-300 rounded-xl px-4 py-3">
              <p className="text-sm text-orange-800 font-semibold">
                ⚠ {formatDateLabel(attendanceDate)} の出席を記録しています（本日ではありません）
                <span className="block text-xs font-normal">
                  Recording attendance for {formatDateLabel(attendanceDate)} — not today
                </span>
              </p>
            </div>
          )}

          {attendancePendingCount > 0 && (
            <div className="flex items-center justify-between gap-3 bg-yellow-50 border border-yellow-300 rounded-xl px-4 py-3">
              <p className="text-sm text-yellow-800">
                ⚠ オフライン保存中の出席が <b>{attendancePendingCount}件</b> あります
                <span className="block text-xs font-normal">
                  {attendancePendingCount} attendance record(s) saved offline
                </span>
              </p>
              <button
                onClick={syncAttendancePending}
                disabled={attendanceSyncing}
                className="shrink-0 text-sm font-semibold text-yellow-900 border border-yellow-400 rounded-full px-3 py-1 disabled:opacity-40"
              >
                {attendanceSyncing ? "送信中... / Sending..." : "今すぐ送信 / Send now"}
              </button>
            </div>
          )}

          {attendanceLoading ? (
            <div
              className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-3"
              aria-label="読み込み中... / Loading..."
            >
              {Array.from({ length: 16 }, (_, i) => (
                <div
                  key={i}
                  className="rounded-xl border-2 border-gray-200 bg-gray-100 px-3 py-6 min-h-28 animate-pulse"
                />
              ))}
            </div>
          ) : visibleAttendanceStudents.length === 0 ? (
            <div className="flex flex-col gap-3 items-start">
              <p className="text-gray-500 text-sm">
                このクラスにはまだ生徒が登録されていません
                <span className="block text-xs">No students registered in this class yet</span>
              </p>
              <Link href="/students" className="text-blue-600 underline text-sm">
                生徒を追加する / Add students
              </Link>
            </div>
          ) : (
            <>
              <p className="text-sm text-gray-600">
                全員デフォルトで出席済みです。休みの生徒だけタップしてください
                <span className="block text-xs text-gray-400">
                  Everyone starts marked present — tap only the students who are absent
                </span>
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-3">
                {visibleAttendanceStudents.map((s, i) => {
                  const label = s.nameEnglish || s.nameKanji;
                  const absence = attendanceAbsences.get(s.studentId);
                  const isSuspended = absence?.status === "suspended";
                  const isAbsent = absence?.status === "absent";
                  const isLate = absence?.status === "late";
                  const isEarlyLeave = absence?.status === "early_leave";
                  return (
                    <button
                      key={s.studentId}
                      onClick={() => handleAttendanceStudentClick(s.studentId, label)}
                      className={`relative rounded-xl border-2 px-3 py-6 min-h-28 flex flex-col items-center justify-center text-center font-medium transition ${
                        isSuspended
                          ? "bg-purple-50 border-purple-500 text-purple-800"
                          : isAbsent
                            ? "bg-red-50 border-red-500 text-red-800"
                            : isLate
                              ? "bg-amber-50 border-amber-500 text-amber-800"
                              : isEarlyLeave
                                ? "bg-blue-50 border-blue-500 text-blue-800"
                                : "bg-green-50 border-green-400 text-green-800"
                      }`}
                    >
                      <span className="absolute top-1 left-2 text-xs font-normal text-gray-400">
                        {i + 1}
                      </span>
                      <span className="block text-[17px]">{s.nameKanji}</span>
                      {s.nameEnglish && (
                        <span className="block text-[11px] font-normal opacity-70">
                          {s.nameEnglish}
                        </span>
                      )}
                      {absence && (
                        <span className="block text-[10px] font-normal mt-0.5">
                          {absence.reason || (isLate ? "遅刻" : isEarlyLeave ? "早退" : "")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {(() => {
                const lateStudents = visibleAttendanceStudents.filter(
                  (s) => attendanceAbsences.get(s.studentId)?.status === "late"
                );
                const earlyLeaveStudents = visibleAttendanceStudents.filter(
                  (s) => attendanceAbsences.get(s.studentId)?.status === "early_leave"
                );
                const absentStudents = visibleAttendanceStudents.filter((s) => {
                  const a = attendanceAbsences.get(s.studentId);
                  return a && a.status !== "late" && a.status !== "early_leave";
                });
                const presentCount = visibleAttendanceStudents.length - absentStudents.length;
                const absentCount = absentStudents.length;
                const lateCount = lateStudents.length;
                const earlyLeaveCount = earlyLeaveStudents.length;
                const attIsToday = attendanceDate === today;

                return (
                  <>
                    <div className="flex items-center justify-between border-t pt-4">
                      <p className="text-sm">
                        出席: <span className="font-bold">{presentCount}</span> / 遅刻:{" "}
                        <span className="font-bold">{lateCount}</span> / 早退:{" "}
                        <span className="font-bold">{earlyLeaveCount}</span> / 欠席:{" "}
                        <span className="font-bold">{absentCount}</span>
                        <span className="block text-xs text-gray-400">
                          Present: {presentCount} / Late: {lateCount} / Early leave: {earlyLeaveCount} /
                          Absent: {absentCount}
                        </span>
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setShowAttendance(false)}
                          disabled={attendanceSubmitting}
                          className="rounded-full bg-gray-100 text-gray-600 px-6 py-3 font-semibold disabled:opacity-40"
                        >
                          キャンセル
                          <span className="block text-[10px] font-normal opacity-70">Cancel</span>
                        </button>
                        <button
                          onClick={() => {
                            setAttendanceSubmitFailed(null);
                            setAttendanceSessionExpired(false);
                            setAttendanceShowConfirmModal(true);
                          }}
                          disabled={attendanceSubmitting}
                          className="rounded-full bg-green-600 text-white px-6 py-3 font-semibold disabled:opacity-40"
                        >
                          確定する
                          <span className="block text-[10px] font-normal opacity-70">Confirm</span>
                        </button>
                      </div>
                    </div>

                    {attendanceSubmitted && !attendanceQueuedOffline && (
                      <p className="text-green-700 font-semibold">
                        ✓ 出席を記録しました
                        <span className="block text-xs font-normal">Attendance recorded</span>
                      </p>
                    )}
                    {attendanceSubmitted && attendanceQueuedOffline && (
                      <p className="text-yellow-800 font-semibold">
                        📶 オフラインのため端末に保存しました。オンラインになったら自動で送信します
                        <span className="block text-xs font-normal">
                          Saved on device (offline) — will send automatically once back online
                        </span>
                      </p>
                    )}

                    {attendanceError && (
                      <div className="flex flex-col items-center gap-2">
                        <p className="text-red-600 text-sm text-center">
                          {attendanceError === "__SESSION_EXPIRED__"
                            ? "セッションの有効期限が切れました / Your session has expired"
                            : attendanceError}
                        </p>
                        {attendanceError === "__SESSION_EXPIRED__" && (
                          <button
                            onClick={() => window.location.reload()}
                            className="rounded-full bg-blue-600 hover:bg-blue-700 text-white px-8 py-4 text-base font-semibold"
                          >
                            🔄 ページを再読み込み
                            <span className="block text-xs font-normal opacity-80">Reload page</span>
                          </button>
                        )}
                      </div>
                    )}

                    {attendanceReasonPickerFor && (
                      <div
                        className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
                        onClick={() => setAttendanceReasonPickerFor(null)}
                      >
                        <div
                          className="bg-white rounded-2xl p-6 w-full max-w-xs max-h-[85vh] overflow-y-auto flex flex-col gap-3"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <p className="font-bold text-center">{attendanceReasonPickerFor.label}</p>
                          <p className="text-xs text-gray-500 text-center mb-1">
                            状況を選んでください
                            <span className="block">Please choose an option</span>
                          </p>

                          {!attendanceShowOtherInput ? (
                            <div className="flex flex-col gap-2">
                              <button
                                onClick={pickAttendanceLate}
                                className="rounded-full border py-3 font-semibold bg-amber-50 border-amber-400 text-amber-800"
                              >
                                遅刻
                                <span className="block text-[10px] font-normal opacity-70">Late</span>
                              </button>
                              <button
                                onClick={pickAttendanceEarlyLeave}
                                className="rounded-full border py-3 font-semibold bg-blue-50 border-blue-400 text-blue-800"
                              >
                                早退
                                <span className="block text-[10px] font-normal opacity-70">Early leave</span>
                              </button>
                              {reasonOptions.map((opt) => (
                                <button
                                  key={opt.id}
                                  onClick={() => pickAttendanceReason(opt.label, opt.status)}
                                  className={`rounded-full border py-3 font-semibold ${
                                    opt.status === "suspended"
                                      ? "bg-purple-50 border-purple-400 text-purple-800"
                                      : "bg-red-50 border-red-400 text-red-700"
                                  }`}
                                >
                                  {opt.label}
                                  <span className="block text-[10px] font-normal opacity-70">{opt.en}</span>
                                </button>
                              ))}
                              <button
                                onClick={() => setAttendanceShowOtherInput(true)}
                                className="rounded-full bg-gray-100 text-gray-600 font-semibold py-3"
                              >
                                その他
                                <span className="block text-[10px] font-normal opacity-70">Other</span>
                              </button>
                              <button
                                onClick={() => setAttendanceReasonPickerFor(null)}
                                className="text-sm text-gray-400 underline mt-1"
                              >
                                キャンセル / Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-col gap-3">
                              <input
                                value={attendanceOtherText}
                                onChange={(e) => setAttendanceOtherText(e.target.value)}
                                placeholder="理由を入力 / Enter reason"
                                autoFocus
                                className="border rounded-lg px-3 py-2"
                              />
                              <div className="flex gap-2">
                                <button
                                  onClick={() => setAttendanceOtherStatus("absent")}
                                  className={`flex-1 rounded-full border py-2 text-sm font-semibold ${
                                    attendanceOtherStatus === "absent"
                                      ? "bg-red-50 border-red-400 text-red-700"
                                      : "border-gray-200 text-gray-400"
                                  }`}
                                >
                                  欠席として
                                  <span className="block text-[10px] font-normal opacity-70">As absent</span>
                                </button>
                                <button
                                  onClick={() => setAttendanceOtherStatus("suspended")}
                                  className={`flex-1 rounded-full border py-2 text-sm font-semibold ${
                                    attendanceOtherStatus === "suspended"
                                      ? "bg-purple-50 border-purple-400 text-purple-800"
                                      : "border-gray-200 text-gray-400"
                                  }`}
                                >
                                  出停として
                                  <span className="block text-[10px] font-normal opacity-70">
                                    As suspended
                                  </span>
                                </button>
                              </div>
                              <button
                                onClick={applyAttendanceOtherReason}
                                disabled={!attendanceOtherText.trim()}
                                className="rounded-full bg-green-600 text-white py-3 font-semibold disabled:opacity-40"
                              >
                                適用する / Apply
                              </button>
                              <button
                                onClick={() => setAttendanceShowOtherInput(false)}
                                className="text-sm text-gray-400 underline"
                              >
                                戻る / Back
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {attendanceShowConfirmModal && (
                      <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50">
                        <div className="bg-white rounded-2xl p-6 w-full max-w-sm max-h-[85vh] overflow-y-auto flex flex-col gap-4">
                          <h2 className="text-lg font-bold text-center">
                            {attIsToday ? (
                              <>
                                本日の出席状況
                                <span className="block text-sm font-normal text-gray-500">
                                  Today&apos;s attendance
                                </span>
                              </>
                            ) : (
                              <>
                                {formatDateLabel(attendanceDate)}の出席状況
                                <span className="block text-sm font-normal text-orange-600">
                                  ⚠ Not today — {attendanceDate}
                                </span>
                              </>
                            )}
                          </h2>
                          <div className="flex justify-around text-center">
                            <div>
                              <p className="text-3xl font-bold text-green-700">{presentCount}</p>
                              <p className="text-sm text-gray-500">
                                出席
                                <span className="block text-xs">Present</span>
                              </p>
                            </div>
                            <div>
                              <p className="text-3xl font-bold text-amber-600">{lateCount}</p>
                              <p className="text-sm text-gray-500">
                                遅刻
                                <span className="block text-xs">Late</span>
                              </p>
                            </div>
                            <div>
                              <p className="text-3xl font-bold text-blue-600">{earlyLeaveCount}</p>
                              <p className="text-sm text-gray-500">
                                早退
                                <span className="block text-xs">Early leave</span>
                              </p>
                            </div>
                            <div>
                              <p className="text-3xl font-bold text-red-600">{absentCount}</p>
                              <p className="text-sm text-gray-500">
                                欠席
                                <span className="block text-xs">Absent</span>
                              </p>
                            </div>
                          </div>
                          {earlyLeaveStudents.length > 0 && (
                            <div>
                              <p className="text-xs text-gray-500 mb-1">早退の生徒: / Early-leave students:</p>
                              <ul className="flex flex-wrap gap-2">
                                {earlyLeaveStudents.map((s) => (
                                  <li
                                    key={s.studentId}
                                    className="text-xs bg-blue-50 text-blue-800 rounded-full px-3 py-1"
                                  >
                                    {s.nameEnglish || s.nameKanji}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {lateStudents.length > 0 && (
                            <div>
                              <p className="text-xs text-gray-500 mb-1">遅刻の生徒: / Late students:</p>
                              <ul className="flex flex-wrap gap-2">
                                {lateStudents.map((s) => (
                                  <li
                                    key={s.studentId}
                                    className="text-xs bg-amber-50 text-amber-800 rounded-full px-3 py-1"
                                  >
                                    {s.nameEnglish || s.nameKanji}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {absentStudents.length > 0 && (
                            <div>
                              <p className="text-xs text-gray-500 mb-1">欠席の生徒: / Absent students:</p>
                              <ul className="flex flex-wrap gap-2">
                                {absentStudents.map((s) => {
                                  const absence = attendanceAbsences.get(s.studentId);
                                  return (
                                    <li
                                      key={s.studentId}
                                      className="text-xs bg-gray-100 text-gray-700 rounded-full px-3 py-1"
                                    >
                                      {s.nameEnglish || s.nameKanji}
                                      {absence && ` (${absence.reason})`}
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          )}

                          {attendanceSessionExpired ? (
                            <div
                              role="alert"
                              className="rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-900 font-semibold text-center"
                            >
                              🔒 ログインの有効期限が切れました。入力した内容はこの端末に保存しました（まだ記録されていません）。「ログインし直す」を押してログインすると、自動で送信されます。
                              <span className="block mt-1 font-normal">
                                Your login has expired. What you entered is saved on this device (not recorded yet). Press &quot;Log in again&quot; — it will be sent automatically after you log in.
                              </span>
                            </div>
                          ) : attendanceSubmitFailed ? (
                            <div
                              role="alert"
                              className="rounded-xl border-2 border-red-400 bg-red-50 px-4 py-3 text-sm text-red-800 font-semibold text-center"
                            >
                              ⚠ {attendanceSubmitFailed}
                            </div>
                          ) : (
                            <p className="text-xs text-gray-400 text-center">
                              この内容で記録します。よろしいですか？
                              <span className="block">Record with this content — is that OK?</span>
                            </p>
                          )}
                          <div className="flex gap-3 mt-2">
                            <button
                              onClick={() => {
                                setAttendanceSubmitFailed(null);
                                setAttendanceSessionExpired(false);
                                setAttendanceShowConfirmModal(false);
                              }}
                              disabled={attendanceSubmitting}
                              className="flex-1 rounded-full border border-gray-300 py-3 font-semibold disabled:opacity-40"
                            >
                              キャンセル / Cancel
                            </button>
                            {attendanceSessionExpired ? (
                              <button
                                onClick={() => {
                                  window.location.href = "/login?next=" + encodeURIComponent("/dashboard");
                                }}
                                className="flex-1 rounded-full bg-blue-600 hover:bg-blue-700 text-white py-3 font-semibold"
                              >
                                ログインし直す / Log in again
                              </button>
                            ) : (
                            <button
                              onClick={handleAttendanceSubmit}
                              disabled={attendanceSubmitting}
                              className="flex-1 rounded-full bg-green-600 text-white py-3 font-semibold disabled:opacity-40"
                            >
                              {attendanceSubmitting
                                ? "送信中... / Sending..."
                                : attendanceSubmitFailed
                                  ? "もう一度送信 / Try again"
                                  : "送信する / Submit"}
                            </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </>
          )}
        </>
      )}

      {editingCell && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => setEditingCell(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm max-h-[85vh] overflow-y-auto flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-center">
              <p className="font-bold">{editingCell.studentLabel}</p>
              <p className="text-sm text-gray-500">{editingCell.date}</p>
            </div>

            {!showOtherInput ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => applyEdit("present")}
                    className={`rounded-full bg-green-50 border border-green-400 text-green-800 font-semibold py-2.5 text-sm ${
                      isCurrentSelection(editingCell, "present") ? "ring-4 ring-green-600" : ""
                    }`}
                  >
                    出席
                    <span className="block text-[10px] font-normal opacity-70">
                      {STATUS_EN.present}
                    </span>
                  </button>
                  <button
                    onClick={() => applyEdit("late")}
                    className={`rounded-full bg-amber-50 border border-amber-400 text-amber-800 font-semibold py-2.5 text-sm ${
                      isCurrentSelection(editingCell, "late") ? "ring-4 ring-amber-600" : ""
                    }`}
                  >
                    遅刻
                    <span className="block text-[10px] font-normal opacity-70">
                      {STATUS_EN.late}
                    </span>
                  </button>
                  <button
                    onClick={() => applyEdit("early_leave")}
                    className={`rounded-full bg-blue-50 border border-blue-400 text-blue-800 font-semibold py-2.5 text-sm ${
                      isCurrentSelection(editingCell, "early_leave") ? "ring-4 ring-blue-600" : ""
                    }`}
                  >
                    早退
                    <span className="block text-[10px] font-normal opacity-70">
                      {STATUS_EN.early_leave}
                    </span>
                  </button>
                  {reasonOptions.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => applyEdit(opt.status, opt.label)}
                      className={`rounded-full border py-2.5 text-sm font-semibold ${
                        opt.status === "suspended"
                          ? "bg-purple-50 border-purple-400 text-purple-800"
                          : "bg-red-50 border-red-400 text-red-700"
                      } ${
                        isCurrentSelection(editingCell, opt.status, opt.label)
                          ? opt.status === "suspended"
                            ? "ring-4 ring-purple-600"
                            : "ring-4 ring-red-600"
                          : ""
                      }`}
                    >
                      {opt.label}
                      <span className="block text-[10px] font-normal opacity-70">{opt.en}</span>
                    </button>
                  ))}
                  <button
                    onClick={() => setShowOtherInput(true)}
                    className={`rounded-full bg-gray-100 text-gray-600 font-semibold py-2.5 text-sm ${
                      isCurrentOther(editingCell, reasonOptions) ? "ring-4 ring-gray-600" : ""
                    }`}
                  >
                    その他
                    <span className="block text-[10px] font-normal opacity-70">Other</span>
                  </button>
                </div>
                <button
                  onClick={() => applyEdit(null)}
                  className={`rounded-full bg-white border border-gray-200 text-gray-400 font-semibold py-3 ${
                    isCurrentSelection(editingCell, null) ? "ring-4 ring-gray-400" : ""
                  }`}
                >
                  空欄にする（未確認）
                  <span className="block text-[10px] font-normal">
                    Clear (mark as not checked)
                  </span>
                </button>
                <button
                  onClick={() => setEditingCell(null)}
                  className="text-sm text-gray-400 underline mt-1"
                >
                  キャンセル / Cancel
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <input
                  value={otherText}
                  onChange={(e) => setOtherText(e.target.value)}
                  placeholder="理由を入力 / Enter reason"
                  autoFocus
                  className="border rounded-lg px-3 py-2"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => setOtherStatus("absent")}
                    className={`flex-1 rounded-full border py-2 text-sm font-semibold ${
                      otherStatus === "absent"
                        ? "bg-red-50 border-red-400 text-red-700"
                        : "border-gray-200 text-gray-400"
                    }`}
                  >
                    欠席として
                    <span className="block text-[10px] font-normal opacity-70">As absent</span>
                  </button>
                  <button
                    onClick={() => setOtherStatus("suspended")}
                    className={`flex-1 rounded-full border py-2 text-sm font-semibold ${
                      otherStatus === "suspended"
                        ? "bg-purple-50 border-purple-400 text-purple-800"
                        : "border-gray-200 text-gray-400"
                    }`}
                  >
                    出停として
                    <span className="block text-[10px] font-normal opacity-70">
                      As suspended
                    </span>
                  </button>
                </div>
                <button
                  onClick={() => applyEdit(otherStatus, otherText.trim())}
                  disabled={!otherText.trim()}
                  className="rounded-full bg-green-600 text-white py-3 font-semibold disabled:opacity-40"
                >
                  適用する / Apply
                </button>
                <button
                  onClick={() => setShowOtherInput(false)}
                  className="text-sm text-gray-400 underline"
                >
                  戻る / Back
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {showBulkModal && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !bulkApplying && setShowBulkModal(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm max-h-[85vh] overflow-y-auto flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-lg font-bold text-center">
              期間で登録
              <span className="block text-sm font-normal text-gray-500">
                Register a date range
              </span>
            </h2>
            <p className="text-xs text-gray-400 text-center -mt-2">
              土日は自動でスキップされます
              <span className="block">Weekends are skipped automatically</span>
            </p>

            {bulkPending ? (
              <div className="flex flex-col gap-4">
                <div className="bg-gray-50 rounded-xl p-4 flex flex-col gap-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-500">
                      生徒
                      <span className="block text-[10px]">Student</span>
                    </span>
                    <span className="font-semibold">
                      {(() => {
                        const s = students.find((s) => s.studentId === bulkStudentId);
                        return s ? s.nameEnglish || s.nameKanji : "";
                      })()}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">
                      期間
                      <span className="block text-[10px]">Date range</span>
                    </span>
                    <span className="font-semibold">
                      {bulkStartDate} 〜 {bulkEndDate}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">
                      登録日数
                      <span className="block text-[10px]">Days to register</span>
                    </span>
                    <span className="font-semibold">
                      {bulkEligibleDayCount}日（平日のみ）
                      <span className="block text-[10px] font-normal">
                        {bulkEligibleDayCount} day(s), weekdays only
                      </span>
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">
                      状態
                      <span className="block text-[10px]">Status</span>
                    </span>
                    <span className="font-bold">{bulkPending.displayLabel}</span>
                  </div>
                </div>

                <p className="text-sm text-center text-gray-600">
                  この内容で登録します。よろしいですか？
                  <span className="block text-xs">Register with this content — is that OK?</span>
                </p>

                {bulkError && <p className="text-red-600 text-sm text-center">{bulkError}</p>}
                {bulkProgress && (
                  <p className="text-sm text-gray-500 text-center">
                    登録中... {bulkProgress.done}/{bulkProgress.total}
                    <span className="block text-xs">
                      Registering... {bulkProgress.done}/{bulkProgress.total}
                    </span>
                  </p>
                )}

                <button
                  onClick={confirmBulk}
                  disabled={bulkApplying}
                  className="rounded-full bg-green-600 text-white py-3 font-semibold disabled:opacity-40"
                >
                  {bulkApplying ? "登録中... / Registering..." : "登録する / Register"}
                </button>
                <button
                  onClick={() => setBulkPending(null)}
                  disabled={bulkApplying}
                  className="text-sm text-gray-400 underline disabled:opacity-40"
                >
                  戻る（選び直す）/ Back (choose again)
                </button>
              </div>
            ) : !bulkShowOtherInput ? (
              <>
                <label className="flex flex-col gap-1 text-sm">
                  生徒
                  <span className="text-xs font-normal text-gray-500">Student</span>
                  <Select
                    value={bulkStudentId}
                    onChange={setBulkStudentId}
                    options={students.map((s) => ({
                      value: s.studentId,
                      label: s.nameEnglish || s.nameKanji,
                    }))}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white flex items-center justify-between gap-2"
                  />
                </label>

                <div className="flex gap-2">
                  <label className="flex-1 flex flex-col gap-1 text-sm">
                    開始日
                    <span className="text-xs font-normal text-gray-500">Start date</span>
                    <input
                      type="date"
                      value={bulkStartDate}
                      onChange={(e) => setBulkStartDate(e.target.value)}
                      className="border rounded-lg px-2 py-2"
                    />
                  </label>
                  <label className="flex-1 flex flex-col gap-1 text-sm">
                    終了日
                    <span className="text-xs font-normal text-gray-500">End date</span>
                    <input
                      type="date"
                      value={bulkEndDate}
                      onChange={(e) => setBulkEndDate(e.target.value)}
                      className="border rounded-lg px-2 py-2"
                    />
                  </label>
                </div>

                {bulkError && <p className="text-red-600 text-sm">{bulkError}</p>}

                <p className="text-xs text-gray-400 text-center mt-1">
                  状態を選択
                  <span className="block">Choose a status</span>
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => selectBulkChoice("present", "", "出席")}
                    disabled={!bulkStudentId}
                    className="rounded-full bg-green-50 border border-green-400 text-green-800 font-semibold py-2.5 text-sm disabled:opacity-40"
                  >
                    出席
                    <span className="block text-[10px] font-normal opacity-70">
                      {STATUS_EN.present}
                    </span>
                  </button>
                  <button
                    onClick={() => selectBulkChoice("late", "", "遅刻")}
                    disabled={!bulkStudentId}
                    className="rounded-full bg-amber-50 border border-amber-400 text-amber-800 font-semibold py-2.5 text-sm disabled:opacity-40"
                  >
                    遅刻
                    <span className="block text-[10px] font-normal opacity-70">
                      {STATUS_EN.late}
                    </span>
                  </button>
                  <button
                    onClick={() => selectBulkChoice("early_leave", "", "早退")}
                    disabled={!bulkStudentId}
                    className="rounded-full bg-blue-50 border border-blue-400 text-blue-800 font-semibold py-2.5 text-sm disabled:opacity-40"
                  >
                    早退
                    <span className="block text-[10px] font-normal opacity-70">
                      {STATUS_EN.early_leave}
                    </span>
                  </button>
                  {reasonOptions.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => selectBulkChoice(opt.status, opt.label, opt.label)}
                      disabled={!bulkStudentId}
                      className={`rounded-full border py-2.5 text-sm font-semibold disabled:opacity-40 ${
                        opt.status === "suspended"
                          ? "bg-purple-50 border-purple-400 text-purple-800"
                          : "bg-red-50 border-red-400 text-red-700"
                      }`}
                    >
                      {opt.label}
                      <span className="block text-[10px] font-normal opacity-70">{opt.en}</span>
                    </button>
                  ))}
                  <button
                    onClick={() => setBulkShowOtherInput(true)}
                    disabled={!bulkStudentId}
                    className="rounded-full bg-gray-100 text-gray-600 font-semibold py-2.5 text-sm disabled:opacity-40"
                  >
                    その他
                    <span className="block text-[10px] font-normal opacity-70">Other</span>
                  </button>
                </div>

                <button
                  onClick={() => setShowBulkModal(false)}
                  className="text-sm text-gray-400 underline mt-1"
                >
                  キャンセル / Cancel
                </button>
              </>
            ) : (
              <div className="flex flex-col gap-3">
                <input
                  value={bulkOtherText}
                  onChange={(e) => setBulkOtherText(e.target.value)}
                  placeholder="理由を入力 / Enter reason"
                  autoFocus
                  className="border rounded-lg px-3 py-2"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => setBulkOtherStatus("absent")}
                    className={`flex-1 rounded-full border py-2 text-sm font-semibold ${
                      bulkOtherStatus === "absent"
                        ? "bg-red-50 border-red-400 text-red-700"
                        : "border-gray-200 text-gray-400"
                    }`}
                  >
                    欠席として
                    <span className="block text-[10px] font-normal opacity-70">As absent</span>
                  </button>
                  <button
                    onClick={() => setBulkOtherStatus("suspended")}
                    className={`flex-1 rounded-full border py-2 text-sm font-semibold ${
                      bulkOtherStatus === "suspended"
                        ? "bg-purple-50 border-purple-400 text-purple-800"
                        : "border-gray-200 text-gray-400"
                    }`}
                  >
                    出停として
                    <span className="block text-[10px] font-normal opacity-70">
                      As suspended
                    </span>
                  </button>
                </div>
                {bulkError && <p className="text-red-600 text-sm">{bulkError}</p>}
                <button
                  onClick={() =>
                    selectBulkChoice(bulkOtherStatus, bulkOtherText.trim(), bulkOtherText.trim())
                  }
                  disabled={!bulkOtherText.trim()}
                  className="rounded-full bg-green-600 text-white py-3 font-semibold disabled:opacity-40"
                >
                  次へ / Next
                </button>
                <button
                  onClick={() => setBulkShowOtherInput(false)}
                  className="text-sm text-gray-400 underline"
                >
                  戻る / Back
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {showClearDayModal && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !clearDayApplying && setShowClearDayModal(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            {clearDayDone !== null ? (
              <>
                <h2 className="text-lg font-bold text-center text-green-700">
                  削除しました
                  <span className="block text-sm font-normal text-gray-500">Deleted</span>
                </h2>
                <p className="text-sm text-center text-gray-600">
                  {clearDayDate} の記録 {clearDayDone}件を削除しました
                  <span className="block text-xs">
                    Removed {clearDayDone} record(s) for {clearDayDate}
                  </span>
                </p>
                <button
                  onClick={() => setShowClearDayModal(false)}
                  className="rounded-full bg-green-600 text-white py-3 font-semibold"
                >
                  閉じる / Close
                </button>
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold text-center text-red-600">
                  特定の日を削除
                  <span className="block text-sm font-normal text-gray-500">
                    Delete a specific day
                  </span>
                </h2>
                <label className="flex flex-col gap-1 text-sm">
                  日付
                  <span className="text-xs font-normal text-gray-500">Date</span>
                  <input
                    type="date"
                    value={clearDayDate}
                    min={`${yearMonth}-01`}
                    max={`${yearMonth}-${pad2(daysInMonth(year, month))}`}
                    disabled={clearDayFinalStep}
                    onChange={(e) => {
                      setClearDayDate(e.target.value);
                      setClearDayFinalStep(false); // re-confirm against the new date's count
                    }}
                    className="border border-gray-300 rounded-lg px-3 py-2 disabled:opacity-60"
                  />
                </label>
                {(() => {
                  const affected = records.filter((r) => r.date === clearDayDate).length;
                  return (
                    <div
                      className={`rounded-xl p-4 text-center ${
                        affected > 0 ? "bg-red-50 border border-red-300" : "bg-gray-50"
                      }`}
                    >
                      <p className={`text-2xl font-bold ${affected > 0 ? "text-red-600" : "text-gray-400"}`}>
                        {affected}
                      </p>
                      <p className="text-xs text-gray-500">
                        {clearDayDate} の記録件数
                        <span className="block text-[10px] text-gray-400">
                          Records for {clearDayDate}
                        </span>
                      </p>
                    </div>
                  );
                })()}

                {!clearDayFinalStep ? (
                  <>
                    <p className="text-xs text-gray-400 text-center">
                      {selectedClass} の {clearDayDate}
                      の出席記録を全員分削除します。空欄（未確認）の状態に戻ります。よろしいですか？
                      <span className="block">
                        Deletes every student's attendance record for {selectedClass} on{" "}
                        {clearDayDate}, back to blank (not checked). Continue?
                      </span>
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setShowClearDayModal(false)}
                        className="rounded-full bg-gray-100 text-gray-600 py-3 font-semibold"
                      >
                        キャンセル / Cancel
                      </button>
                      <button
                        onClick={() => setClearDayFinalStep(true)}
                        disabled={records.filter((r) => r.date === clearDayDate).length === 0}
                        className="rounded-full bg-red-600 text-white py-3 font-semibold disabled:opacity-40"
                      >
                        次へ / Next
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="bg-red-50 border border-red-300 rounded-xl p-4">
                      <p className="text-sm text-red-800 font-semibold text-center">
                        ⚠ この削除は完全に永久的です。バックアップはなく、二度と復元できません
                        <span className="block text-xs font-normal mt-1">
                          This deletion is permanent — there is no backup and it can never be
                          recovered.
                        </span>
                      </p>
                    </div>
                    {clearDayError && (
                      <p className="text-red-600 text-sm text-center">{clearDayError}</p>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setClearDayFinalStep(false)}
                        disabled={clearDayApplying}
                        className="rounded-full bg-gray-100 text-gray-600 py-3 font-semibold disabled:opacity-40"
                      >
                        戻る / Back
                      </button>
                      <button
                        onClick={handleClearDay}
                        disabled={clearDayApplying}
                        className="rounded-full bg-red-600 text-white py-3 font-semibold disabled:opacity-40"
                      >
                        {clearDayApplying ? "削除中... / Deleting..." : "本当に削除する / Really delete"}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 right-6 z-50 print:hidden">
          <div className="bg-gray-900 text-white text-sm rounded-full px-4 py-2.5 shadow-lg">
            {toast}
          </div>
        </div>
      )}
    </main>
  );
}
