"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSelectedClass } from "@/hooks/useSelectedClass";
import {
  classNameToBranchGrade,
  branchGradeToClassName,
  type GradeShort,
} from "@/lib/classes";
import { apiFetch, SessionExpiredError } from "@/lib/apiFetch";
import { SkeletonBlock } from "@/components/Skeleton";
import type { AttendanceStatus, SpecialistCategory } from "@/lib/sheets";
import { isCategoryActiveInMonth } from "@/lib/specialistCategory";
import Select from "@/components/Select";

const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];
const GRADES: GradeShort[] = ["長", "中", "少"];
// 最 is a 4th, always-manual row shown alongside the 3 real grades — not
// tied to any class/roster/attendance, so it's deliberately kept out of
// GRADES itself (which drives the real-attendance fetch and auto-fill
// queue below) and only added into ROWS for rendering/totals.
type Row = GradeShort | "最";
const ROWS: Row[] = [...GRADES, "最"];

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function countsAsPresent(status: AttendanceStatus): boolean {
  return status === "present" || status === "late" || status === "early_leave";
}

function cellKey(categoryId: string, grade: string, date?: string) {
  return date ? `${categoryId}|${grade}|${date}` : `${categoryId}|${grade}`;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Combines what used to be two separate pages (専門コーチ予定 / 専門コーチ人数)
// into one table: each day cell has a checkbox, plus — only once checked —
// an optional participant-count input right under it. Unchecking always
// clears any count that cell had too, so "unchecked" and "no number" never
// drift apart the way they could when these lived on separate pages.
export default function SpecialistCoachPage() {
  const router = useRouter();
  const { selectedClass, loaded } = useSelectedClass();
  // classNameToBranchGrade returns a fresh object every call — memoize so
  // the effect below (which depends on it) doesn't see a "new" value and
  // refetch on every render, which was causing an infinite fetch loop.
  const branchGrade = useMemo(
    () => (selectedClass ? classNameToBranchGrade(selectedClass) : null),
    [selectedClass]
  );

  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1); // 1-based

  const [categories, setCategories] = useState<SpecialistCategory[]>([]);
  // "categoryId|grade" -> Set of checked "YYYY-MM-DD" dates, this branch+month.
  const [checkedDates, setCheckedDates] = useState<Record<string, Set<string>>>({});
  // "categoryId|grade" -> total present that day, for every grade in the
  // branch (needed to show/cap against every row, not just this tablet's).
  const [presentTotals, setPresentTotals] = useState<Record<string, Record<string, number>>>({});
  // "categoryId|grade|date" -> participant count, last confirmed saved.
  const savedCountsRef = useRef<Record<string, number>>({});
  // Same shape, but the live input text (may be mid-edit, unsaved).
  const [draftCounts, setDraftCounts] = useState<Record<string, string>>({});
  // Same two-ref/state shape as the pair above, but for the separate
  // unit-quantity 3rd line (only rendered for categories with a unit set)
  // -- entirely independent data, never derived from draftCounts/savedCountsRef.
  const savedUnitCountsRef = useRef<Record<string, number>>({});
  const [draftUnitCounts, setDraftUnitCounts] = useState<Record<string, string>>({});
  // "最" has no roster/attendance behind it, so its "checked" state isn't
  // persisted anywhere -- it's purely a local UI gate (checkbox reveals the
  // number input, matching 長/中/少's check-then-type flow) seeded from
  // whichever cells already have a saved count on load.
  const [saiChecked, setSaiChecked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A cell being toggled (checkbox) or committed (count) — either one
  // disables just that cell's inputs while its request is in flight.
  const [busyCellKey, setBusyCellKey] = useState<string | null>(null);

  // Live-edited category names, kept separate from `categories` (which
  // only updates once a rename is confirmed saved) — comparing a draft to
  // its own live-mutated state would always look "unchanged" and silently
  // skip the save (see the チェック label header bug this mirrors).
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [savingNameId, setSavingNameId] = useState<string | null>(null);

  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryUnit, setNewCategoryUnit] = useState("");
  // 年長/年中/年少 default quantities for the new item's 3rd line -- only
  // meaningful (and only required) once newCategoryUnit has text in it.
  const [newCategoryDefaults, setNewCategoryDefaults] = useState({
    long: "",
    chu: "",
    sho: "",
  });
  const [addingCategory, setAddingCategory] = useState(false);
  // false = 毎月 (regular, shown every month); true = この月のみ (spot,
  // shown only in the month it's added from).
  const [newCategoryOnlyThisMonth, setNewCategoryOnlyThisMonth] = useState(false);
  // Existing spot activity picked to add into the currently viewed month.
  const [spotToAddId, setSpotToAddId] = useState("");
  const [addingSpot, setAddingSpot] = useState(false);

  // ✕ never deletes a row any more -- it ends (regular) or removes-from-
  // this-month (spot), behind a modal that requires typing the item's name.
  const [removeTarget, setRemoveTarget] = useState<SpecialistCategory | null>(null);
  const [removeConfirmText, setRemoveConfirmText] = useState("");
  const [removing, setRemoving] = useState(false);
  const [showEnded, setShowEnded] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // Inline per-category unit edit (mirrors nameDrafts/savingNameId, but for
  // unit+defaults together) -- undefined means "not currently being edited
  // here," so an untouched legacy category's fields never render as blank
  // inputs implying 0.
  const [unitEditDrafts, setUnitEditDrafts] = useState<
    Record<string, { unit: string; long: string; chu: string; sho: string }>
  >({});
  const [savingUnitId, setSavingUnitId] = useState<string | null>(null);

  const yearMonth = `${year}-${pad2(month)}`;
  const branch = branchGrade?.branch ?? "";
  const myGrade = branchGrade?.grade ?? "";

  const load = useCallback(async () => {
    if (!branch) return;
    setLoading(true);
    setError(null);
    try {
      const [
        categoriesRes,
        attendanceRes,
        participationRes,
        unitCountRes,
        ...classAttendanceResList
      ] = await Promise.all([
        apiFetch(`/api/specialist/categories?branch=${encodeURIComponent(branch)}`),
        apiFetch(
          `/api/specialist/attendance?branch=${encodeURIComponent(branch)}&month=${yearMonth}`
        ),
        apiFetch(
          `/api/specialist/participation?branch=${encodeURIComponent(branch)}&month=${yearMonth}`
        ),
        apiFetch(
          `/api/specialist/unit-count?branch=${encodeURIComponent(branch)}&month=${yearMonth}`
        ),
        ...GRADES.map((g) =>
          apiFetch(
            `/api/attendance?class=${encodeURIComponent(
              branchGradeToClassName(branch as "プロンポン" | "トンロー", g)
            )}&month=${yearMonth}`
          )
        ),
      ]);
      if (
        !categoriesRes.ok ||
        !attendanceRes.ok ||
        !participationRes.ok ||
        !unitCountRes.ok ||
        classAttendanceResList.some((r) => !r.ok)
      ) {
        throw new Error("failed");
      }
      const categoriesData = await categoriesRes.json();
      const attendanceData = await attendanceRes.json();
      const participationData = await participationRes.json();
      const unitCountData = await unitCountRes.json();
      const loadedCategories: SpecialistCategory[] = categoriesData.categories ?? [];
      setCategories(loadedCategories);
      setNameDrafts(
        Object.fromEntries(loadedCategories.map((c) => [c.categoryId, c.name]))
      );

      const cells: { categoryId: string; grade: string; date: string }[] =
        attendanceData.cells ?? [];
      const next: Record<string, Set<string>> = {};
      for (const cell of cells) {
        const key = cellKey(cell.categoryId, cell.grade);
        if (!next[key]) next[key] = new Set();
        next[key].add(cell.date);
      }
      setCheckedDates(next);

      // Present totals per grade+date, from the real attendance sheet.
      const totals: Record<string, Record<string, number>> = {};
      for (let i = 0; i < GRADES.length; i++) {
        const g = GRADES[i];
        const data = await classAttendanceResList[i].json();
        const records: { date: string; status: AttendanceStatus }[] = data.records ?? [];
        const byDate: Record<string, number> = {};
        for (const r of records) {
          if (!countsAsPresent(r.status)) continue;
          byDate[r.date] = (byDate[r.date] ?? 0) + 1;
        }
        totals[g] = byDate;
      }
      setPresentTotals(totals);

      const participationCells: {
        categoryId: string;
        grade: string;
        date: string;
        count: number;
      }[] = participationData.cells ?? [];
      const saved: Record<string, number> = {};
      for (const cell of participationCells) {
        saved[cellKey(cell.categoryId, cell.grade, cell.date)] = cell.count;
      }
      savedCountsRef.current = saved;
      setDraftCounts(Object.fromEntries(Object.entries(saved).map(([k, v]) => [k, String(v)])));
      setSaiChecked(new Set(Object.keys(saved).filter((k) => k.split("|")[1] === "最")));

      const unitCountCells: {
        categoryId: string;
        grade: string;
        date: string;
        count: number;
      }[] = unitCountData.cells ?? [];
      const savedUnit: Record<string, number> = {};
      for (const cell of unitCountCells) {
        savedUnit[cellKey(cell.categoryId, cell.grade, cell.date)] = cell.count;
      }
      savedUnitCountsRef.current = savedUnit;
      setDraftUnitCounts(
        Object.fromEntries(Object.entries(savedUnit).map(([k, v]) => [k, String(v)]))
      );

      // Fire-and-forget: every kid present normally joins 専門コーチ too, so
      // a checked day that has no count yet -- either just checked before
      // today's attendance existed, or attendance only just got taken --
      // defaults to "everyone" (今日の出席人数) the moment both are true,
      // without the teacher having to open this page and type it in. Not
      // awaited so it never delays the loading spinner; paced (not all at
      // once) to stay under quota, same as 期間で登録's bulk writes
      // elsewhere; each cell updates in place as its own request resolves.
      const toFill: { categoryId: string; grade: GradeShort; date: string; total: number }[] = [];
      // Same idea, but for the unit-quantity 3rd line: a checked day with
      // no unit count yet defaults to that grade's preset -- not gated on
      // attendance at all, since it has nothing to do with headcount.
      const toFillUnit: { categoryId: string; grade: GradeShort; date: string; defaultValue: number }[] = [];
      for (const grade of GRADES) {
        const gradeTotals = totals[grade] ?? {};
        for (const c of loadedCategories) {
          const dates = next[cellKey(c.categoryId, grade)];
          if (!dates) continue;
          for (const date of dates) {
            const total = gradeTotals[date] ?? 0;
            const key = cellKey(c.categoryId, grade, date);
            if (total > 0 && saved[key] === undefined) {
              toFill.push({ categoryId: c.categoryId, grade, date, total });
            }
            if (c.unit && savedUnit[key] === undefined) {
              const defaultValue =
                grade === "長" ? c.defaultLong : grade === "中" ? c.defaultChu : c.defaultSho;
              if (defaultValue !== null && defaultValue !== undefined) {
                toFillUnit.push({ categoryId: c.categoryId, grade, date, defaultValue });
              }
            }
          }
        }
      }
      (async () => {
        for (const { categoryId, grade, date, total } of toFill) {
          await autoFillDefaultCount(categoryId, grade, date, total);
          await sleep(250); // pace requests to stay under quota
        }
      })();
      (async () => {
        for (const { categoryId, grade, date, defaultValue } of toFillUnit) {
          await autoFillUnitDefault(categoryId, grade, date, defaultValue);
          await sleep(250); // pace requests to stay under quota
        }
      })();
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setError("__SESSION_EXPIRED__");
      } else {
        setError("データの取得に失敗しました / Failed to load data");
      }
    } finally {
      setLoading(false);
    }
  }, [branch, yearMonth]);

  useEffect(() => {
    if (!loaded) return;
    if (!selectedClass || !branchGrade) {
      router.replace("/");
      return;
    }
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, selectedClass, branchGrade, router, load]);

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

  // Silently defaults a checked-but-uncounted day to "everyone" (total
  // present that day) -- not a user-initiated correction, so no confirm
  // dialog and no visible error on failure (best-effort; a still-missing
  // count just gets picked up again on the next load). Never overwrites an
  // already-saved count -- callers only invoke this when one doesn't exist.
  async function autoFillDefaultCount(
    categoryId: string,
    grade: GradeShort,
    date: string,
    total: number
  ) {
    const key = cellKey(categoryId, grade, date);
    setDraftCounts((prev) => ({ ...prev, [key]: String(total) }));
    try {
      const res = await fetch("/api/specialist/participation", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, categoryId, grade, date, count: total }),
      });
      if (!res.ok) throw new Error("failed");
      savedCountsRef.current[key] = total;
    } catch {
      // best-effort -- leave the optimistic draft showing, retry next load
    }
  }

  // Same best-effort shape as autoFillDefaultCount, for the separate
  // unit-quantity 3rd line -- fills from this category's per-grade preset
  // default instead of today's attendance headcount, and is never gated on
  // attendance existing (it has nothing to do with headcount).
  async function autoFillUnitDefault(
    categoryId: string,
    grade: GradeShort,
    date: string,
    defaultValue: number
  ) {
    const key = cellKey(categoryId, grade, date);
    setDraftUnitCounts((prev) => ({ ...prev, [key]: String(defaultValue) }));
    try {
      const res = await fetch("/api/specialist/unit-count", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, categoryId, grade, date, count: defaultValue }),
      });
      if (!res.ok) throw new Error("failed");
      savedUnitCountsRef.current[key] = defaultValue;
    } catch {
      // best-effort -- leave the optimistic draft showing, retry next load
    }
  }

  async function toggleChecked(categoryId: string, grade: GradeShort, date: string) {
    const key = cellKey(categoryId, grade);
    const countKey = cellKey(categoryId, grade, date);
    const isChecked = checkedDates[key]?.has(date) ?? false;
    const next = !isChecked;
    const existingCount = savedCountsRef.current[countKey];
    const category = categories.find((c) => c.categoryId === categoryId);
    const existingUnitCount = savedUnitCountsRef.current[countKey];

    // Unchecking is confirmed every single time, whether or not a count was
    // ever entered — it's easy to tap by accident, this page is usually
    // only opened a few times a month, and unchecking also silently clears
    // any participant count already saved for that day.
    if (isChecked) {
      const categoryName = category?.name ?? "";
      const alsoUnitLine = category?.unit ? "・数量" : "";
      const alsoUnitLineEn = category?.unit ? " and quantity" : "";
      if (
        !window.confirm(
          `「${categoryName}」${date} のチェックを外しますか？\n入力していた参加人数${alsoUnitLine}があれば、それも削除されます。\n\nRemove the checkmark for "${categoryName}" on ${date}? Any participant count${alsoUnitLineEn} entered for that day will be deleted too.`
        )
      ) {
        return;
      }
    }

    // optimistic update — checkbox
    setCheckedDates((prev) => {
      const copy = { ...prev };
      const set = new Set(copy[key] ?? []);
      if (next) set.add(date);
      else set.delete(date);
      copy[key] = set;
      return copy;
    });
    // optimistic update — clear both counts when unchecking
    if (!next) {
      setDraftCounts((prev) => ({ ...prev, [countKey]: "" }));
      setDraftUnitCounts((prev) => ({ ...prev, [countKey]: "" }));
    }
    setBusyCellKey(countKey);
    setError(null);

    // Sequenced, not parallel: the checkbox is the source of truth, and
    // the count-clear is a follow-up consequence of it, not an independent
    // action. Firing both at once meant a network hiccup on ONLY the
    // count-clear call would fail the combined check and revert the
    // checkbox back to "checked" in the UI — even though the server had
    // already genuinely unchecked it — leaving the UI showing stale data
    // out of sync with the server, and the orphaned count able to resurface
    // ("ghost data") if that cell got checked again before ever reloading.
    try {
      const attendanceRes = await fetch("/api/specialist/attendance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, categoryId, grade, date, checked: next }),
      });
      if (!attendanceRes.ok) throw new Error("failed");
    } catch {
      setError("保存に失敗しました / Failed to save");
      // the checkbox itself never actually changed server-side — revert it
      // (and the count draft, which was only ever an optimistic guess).
      setCheckedDates((prev) => {
        const copy = { ...prev };
        const set = new Set(copy[key] ?? []);
        if (isChecked) set.add(date);
        else set.delete(date);
        copy[key] = set;
        return copy;
      });
      setDraftCounts((prev) => ({
        ...prev,
        [countKey]: existingCount !== undefined ? String(existingCount) : "",
      }));
      setDraftUnitCounts((prev) => ({
        ...prev,
        [countKey]: existingUnitCount !== undefined ? String(existingUnitCount) : "",
      }));
      setBusyCellKey(null);
      return;
    }

    // Checkbox is now confirmed saved. If we also need to clear a count,
    // that's a second, separate step — its failure must NOT revert the
    // checkbox above, since that really did succeed.
    if (!next && existingCount !== undefined) {
      try {
        const participationRes = await fetch("/api/specialist/participation", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ branch, categoryId, grade, date, count: null }),
        });
        if (!participationRes.ok) throw new Error("failed");
        delete savedCountsRef.current[countKey];
      } catch {
        setError(
          "チェックは外しましたが、参加人数の削除に失敗しました。もう一度チェックを付けて外すか、再読み込みしてください / Unchecked, but couldn't clear the saved count — check it and uncheck it again, or reload"
        );
      }
    }
    // Same follow-up clear for the unit-quantity 3rd line, independent of
    // the headcount clear above.
    if (!next && existingUnitCount !== undefined) {
      try {
        const unitCountRes = await fetch("/api/specialist/unit-count", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ branch, categoryId, grade, date, count: null }),
        });
        if (!unitCountRes.ok) throw new Error("failed");
        delete savedUnitCountsRef.current[countKey];
      } catch {
        setError(
          "チェックは外しましたが、数量の削除に失敗しました。もう一度チェックを付けて外すか、再読み込みしてください / Unchecked, but couldn't clear the saved quantity — check it and uncheck it again, or reload"
        );
      }
    }
    // Just checked, and that day's attendance is already taken -- default
    // straight to "everyone" (see autoFillDefaultCount) instead of leaving
    // it blank for the teacher to type in every time.
    if (next && existingCount === undefined) {
      const total = presentTotals[grade]?.[date] ?? 0;
      if (total > 0) await autoFillDefaultCount(categoryId, grade, date, total);
    }
    // Same for the unit-quantity 3rd line, filled from this category's
    // per-grade preset -- independent of attendance/headcount.
    if (next && existingUnitCount === undefined && category?.unit) {
      const defaultValue =
        grade === "長" ? category.defaultLong : grade === "中" ? category.defaultChu : category.defaultSho;
      if (defaultValue !== null && defaultValue !== undefined) {
        await autoFillUnitDefault(categoryId, grade, date, defaultValue);
      }
    }
    setBusyCellKey(null);
  }

  // 最's equivalent of toggleChecked — but since there's no roster/
  // attendance to persist a "checked" flag against, checking just reveals
  // the number input (nothing to save yet) and unchecking clears any saved
  // count via commitCount's own confirm dialog, same wording as the other
  // rows get from their count-change confirm.
  async function toggleSaiChecked(categoryId: string, date: string, countKey: string) {
    const isChecked = saiChecked.has(countKey);
    if (isChecked) {
      const existing = savedCountsRef.current[countKey];
      if (existing !== undefined) {
        await commitCount(categoryId, "最", date, "", Infinity);
        // still has a saved value -> the confirm dialog was cancelled, so
        // leave the checkbox/input exactly as they were.
        if (savedCountsRef.current[countKey] !== undefined) return;
      }
      setSaiChecked((prev) => {
        const copy = new Set(prev);
        copy.delete(countKey);
        return copy;
      });
    } else {
      setSaiChecked((prev) => new Set(prev).add(countKey));
      // Persist the check immediately with 0 -- 最 has no roster total to
      // default to like the other rows get (autoFillDefaultCount), so
      // without an explicit write here the checkmark is pure local state
      // until a count is typed and committed. Navigating to a different
      // month before that silently lost it, since a reload only
      // re-derives saiChecked from rows actually saved on the sheet.
      // Best-effort, same as autoFillDefaultCount: leave the optimistic
      // state showing even if this write fails.
      setDraftCounts((prev) => ({ ...prev, [countKey]: "0" }));
      try {
        const res = await fetch("/api/specialist/participation", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ branch, categoryId, grade: "最", date, count: 0 }),
        });
        if (res.ok) savedCountsRef.current[countKey] = 0;
      } catch {
        // best-effort -- leave the optimistic draft/checked state showing
      }
    }
  }

  async function commitCount(
    categoryId: string,
    grade: Row,
    date: string,
    rawValue: string,
    total: number
  ) {
    const key = cellKey(categoryId, grade, date);
    const original = savedCountsRef.current[key];

    const trimmed = rawValue.trim();
    let parsed: number | null = trimmed === "" ? null : Number(trimmed);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) {
      setDraftCounts((prev) => ({
        ...prev,
        [key]: original !== undefined ? String(original) : "",
      }));
      return;
    }
    if (parsed !== null) {
      parsed = Math.floor(parsed);
      if (parsed > total) parsed = total; // can't have more participants than kids present
    }

    if (parsed === (original ?? null)) {
      setDraftCounts((prev) => ({ ...prev, [key]: parsed === null ? "" : String(parsed) }));
      return;
    }

    // Number inputs misfire easily (scroll wheel, stray taps on the
    // up/down arrows) — confirm before actually writing a real change.
    const categoryName = categories.find((c) => c.categoryId === categoryId)?.name ?? "";
    const fromLabel = original === undefined ? "未入力" : String(original);
    const toLabel = parsed === null ? "未入力" : String(parsed);
    if (
      !window.confirm(
        `「${categoryName}」${date} の参加人数を ${fromLabel} → ${toLabel} に変更しますか？\nChange the participant count for "${categoryName}" on ${date} from ${fromLabel} to ${toLabel}?`
      )
    ) {
      setDraftCounts((prev) => ({
        ...prev,
        [key]: original !== undefined ? String(original) : "",
      }));
      return;
    }

    setBusyCellKey(key);
    setError(null);
    try {
      const res = await fetch("/api/specialist/participation", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, categoryId, grade, date, count: parsed }),
      });
      if (!res.ok) throw new Error("failed");
      if (parsed === null) {
        delete savedCountsRef.current[key];
      } else {
        savedCountsRef.current[key] = parsed;
      }
      setDraftCounts((prev) => ({ ...prev, [key]: parsed === null ? "" : String(parsed) }));
    } catch {
      setError("保存に失敗しました / Failed to save");
      setDraftCounts((prev) => ({
        ...prev,
        [key]: original !== undefined ? String(original) : "",
      }));
    } finally {
      setBusyCellKey(null);
    }
  }

  // Same shape as commitCount, for the unit-quantity 3rd line -- always
  // uncapped (there's no "total" to clamp against, same as the 最 row).
  async function commitUnitCount(
    categoryId: string,
    grade: GradeShort,
    date: string,
    rawValue: string
  ) {
    const key = cellKey(categoryId, grade, date);
    const original = savedUnitCountsRef.current[key];

    const trimmed = rawValue.trim();
    let parsed: number | null = trimmed === "" ? null : Number(trimmed);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) {
      setDraftUnitCounts((prev) => ({
        ...prev,
        [key]: original !== undefined ? String(original) : "",
      }));
      return;
    }

    if (parsed === (original ?? null)) {
      setDraftUnitCounts((prev) => ({ ...prev, [key]: parsed === null ? "" : String(parsed) }));
      return;
    }

    const category = categories.find((c) => c.categoryId === categoryId);
    const categoryName = category?.name ?? "";
    const unit = category?.unit ?? "";
    const fromLabel = original === undefined ? "未入力" : `${original}${unit}`;
    const toLabel = parsed === null ? "未入力" : `${parsed}${unit}`;
    if (
      !window.confirm(
        `「${categoryName}」${date} の数量を ${fromLabel} → ${toLabel} に変更しますか？\nChange the quantity for "${categoryName}" on ${date} from ${fromLabel} to ${toLabel}?`
      )
    ) {
      setDraftUnitCounts((prev) => ({
        ...prev,
        [key]: original !== undefined ? String(original) : "",
      }));
      return;
    }

    setBusyCellKey(key);
    setError(null);
    try {
      const res = await fetch("/api/specialist/unit-count", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, categoryId, grade, date, count: parsed }),
      });
      if (!res.ok) throw new Error("failed");
      if (parsed === null) {
        delete savedUnitCountsRef.current[key];
      } else {
        savedUnitCountsRef.current[key] = parsed;
      }
      setDraftUnitCounts((prev) => ({ ...prev, [key]: parsed === null ? "" : String(parsed) }));
    } catch {
      setError("保存に失敗しました / Failed to save");
      setDraftUnitCounts((prev) => ({
        ...prev,
        [key]: original !== undefined ? String(original) : "",
      }));
    } finally {
      setBusyCellKey(null);
    }
  }

  async function saveNameEdit(categoryId: string, value: string) {
    const original = categories.find((c) => c.categoryId === categoryId)?.name ?? "";
    if (value === original || !value.trim()) {
      setNameDrafts((prev) => ({ ...prev, [categoryId]: original }));
      return;
    }
    setSavingNameId(categoryId);
    setError(null);
    try {
      const res = await fetch("/api/specialist/categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId, name: value }),
      });
      if (!res.ok) throw new Error("failed");
      setCategories((prev) =>
        prev.map((c) => (c.categoryId === categoryId ? { ...c, name: value } : c))
      );
    } catch {
      setError("名前の保存に失敗しました / Failed to save the name");
      setNameDrafts((prev) => ({ ...prev, [categoryId]: original }));
    } finally {
      setSavingNameId(null);
    }
  }

  // Opens the inline unit/defaults editor for one category, seeded from
  // its current values (blank strings for a legacy category with no unit
  // yet) -- a no-op if it's already open.
  function openUnitEdit(c: SpecialistCategory) {
    setUnitEditDrafts((prev) =>
      prev[c.categoryId]
        ? prev
        : {
            ...prev,
            [c.categoryId]: {
              unit: c.unit,
              long: c.defaultLong !== null ? String(c.defaultLong) : "",
              chu: c.defaultChu !== null ? String(c.defaultChu) : "",
              sho: c.defaultSho !== null ? String(c.defaultSho) : "",
            },
          }
    );
  }

  function closeUnitEdit(categoryId: string) {
    setUnitEditDrafts((prev) => {
      const copy = { ...prev };
      delete copy[categoryId];
      return copy;
    });
  }

  async function saveUnitEdit(categoryId: string) {
    const draft = unitEditDrafts[categoryId];
    if (!draft) return;
    const unit = draft.unit.trim();
    const defaultLong = unit ? Number(draft.long) : null;
    const defaultChu = unit ? Number(draft.chu) : null;
    const defaultSho = unit ? Number(draft.sho) : null;
    if (
      unit &&
      (draft.long === "" ||
        draft.chu === "" ||
        draft.sho === "" ||
        !Number.isFinite(defaultLong) ||
        !Number.isFinite(defaultChu) ||
        !Number.isFinite(defaultSho))
    ) {
      return;
    }

    setSavingUnitId(categoryId);
    setError(null);
    try {
      const res = await fetch("/api/specialist/categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId, unit, defaultLong, defaultChu, defaultSho }),
      });
      if (!res.ok) throw new Error("failed");
      setCategories((prev) =>
        prev.map((c) =>
          c.categoryId === categoryId ? { ...c, unit, defaultLong, defaultChu, defaultSho } : c
        )
      );
      closeUnitEdit(categoryId);
    } catch {
      setError("単位の保存に失敗しました / Failed to save the unit");
    } finally {
      setSavingUnitId(null);
    }
  }

  async function addCategory() {
    const name = newCategoryName.trim();
    const unit = newCategoryUnit.trim();
    if (!name || !branch) return;
    // Mirrors the Add button's own disabled condition -- all 3 defaults
    // required once a unit is set, none sent otherwise.
    const defaultLong = unit ? Number(newCategoryDefaults.long) : null;
    const defaultChu = unit ? Number(newCategoryDefaults.chu) : null;
    const defaultSho = unit ? Number(newCategoryDefaults.sho) : null;
    if (
      unit &&
      (newCategoryDefaults.long === "" ||
        newCategoryDefaults.chu === "" ||
        newCategoryDefaults.sho === "" ||
        !Number.isFinite(defaultLong) ||
        !Number.isFinite(defaultChu) ||
        !Number.isFinite(defaultSho))
    ) {
      return;
    }

    setAddingCategory(true);
    setError(null);
    try {
      const res = await fetch("/api/specialist/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branch,
          name,
          unit,
          defaultLong,
          defaultChu,
          defaultSho,
          months: newCategoryOnlyThisMonth ? [yearMonth] : [],
        }),
      });
      if (!res.ok) throw new Error("failed");
      const { categoryId } = await res.json();
      setCategories((prev) => [
        ...prev,
        {
          categoryId,
          branch,
          name,
          unit,
          defaultLong,
          defaultChu,
          defaultSho,
          months: newCategoryOnlyThisMonth ? [yearMonth] : [],
          endedFrom: "",
        },
      ]);
      setNameDrafts((prev) => ({ ...prev, [categoryId]: name }));
      setNewCategoryName("");
      setNewCategoryUnit("");
      setNewCategoryDefaults({ long: "", chu: "", sho: "" });
      setNewCategoryOnlyThisMonth(false);
    } catch {
      setError("項目の追加に失敗しました / Failed to add item");
    } finally {
      setAddingCategory(false);
    }
  }

  // PATCHes months/endedFrom only (name/unit untouched server-side) and
  // mirrors the change locally once confirmed saved.
  async function patchCategoryVisibility(
    categoryId: string,
    patch: { months?: string[]; endedFrom?: string }
  ) {
    const res = await fetch("/api/specialist/categories", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryId, ...patch }),
    });
    if (!res.ok) throw new Error("failed");
    setCategories((prev) =>
      prev.map((c) => (c.categoryId === categoryId ? { ...c, ...patch } : c))
    );
  }

  // Whether anything is recorded for this category in the month on screen
  // (checks, headcounts or unit quantities) -- all three are loaded per
  // month, so their keys only ever cover the viewed month.
  function categoryHasDataThisMonth(categoryId: string): boolean {
    const prefix = `${categoryId}|`;
    for (const [k, dates] of Object.entries(checkedDates)) {
      if (k.startsWith(prefix) && dates.size > 0) return true;
    }
    for (const [k, v] of Object.entries(draftCounts)) {
      if (k.startsWith(prefix) && v !== "") return true;
    }
    for (const [k, v] of Object.entries(draftUnitCounts)) {
      if (k.startsWith(prefix) && v !== "") return true;
    }
    return false;
  }

  // Removing a spot activity from a month with nothing recorded in it is
  // harmless (no data to hide), so skip the modal; everything else --
  // every regular activity, and a spot month that has data -- goes
  // through the type-the-name confirmation.
  function requestRemove(c: SpecialistCategory) {
    if (c.months.length > 0 && !categoryHasDataThisMonth(c.categoryId)) {
      void confirmRemove(c);
      return;
    }
    setRemoveConfirmText("");
    setRemoveTarget(c);
  }

  async function confirmRemove(c: SpecialistCategory) {
    setRemoving(true);
    setError(null);
    try {
      if (c.months.length > 1) {
        // Spot: just drop this month -- re-adding it later brings back
        // everything recorded here, since the data is keyed by categoryId.
        await patchCategoryVisibility(c.categoryId, {
          months: c.months.filter((m) => m !== yearMonth),
        });
      } else {
        // Regular, or a spot's last month: end it from this month on.
        // Never a physical delete, and never an empty months list (that
        // would silently turn a spot into an every-month activity).
        await patchCategoryVisibility(c.categoryId, { endedFrom: yearMonth });
      }
      setRemoveTarget(null);
    } catch {
      setError("保存に失敗しました / Failed to save");
    } finally {
      setRemoving(false);
    }
  }

  async function restoreCategory(c: SpecialistCategory) {
    setRestoringId(c.categoryId);
    setError(null);
    try {
      await patchCategoryVisibility(c.categoryId, { endedFrom: "" });
    } catch {
      setError("復元に失敗しました / Failed to restore");
    } finally {
      setRestoringId(null);
    }
  }

  async function addSpotToThisMonth() {
    const c = categories.find((x) => x.categoryId === spotToAddId);
    if (!c) return;
    setAddingSpot(true);
    setError(null);
    try {
      await patchCategoryVisibility(c.categoryId, {
        months: Array.from(new Set([...c.months, yearMonth])).sort(),
      });
      setSpotToAddId("");
    } catch {
      setError("項目の追加に失敗しました / Failed to add item");
    } finally {
      setAddingSpot(false);
    }
  }

  // 毎月 ⇄ この月のみ, for fixing a mis-set type after creation.
  async function setCategoryType(c: SpecialistCategory, onlyThisMonth: boolean) {
    if (onlyThisMonth === c.months.length > 0) return;
    if (
      onlyThisMonth &&
      !window.confirm(
        `「${c.name}」を${year}年${month}月のみの表示に変更します。他の月では非表示になりますが、記録は消えません（「毎月」に戻すと再表示されます）。\n\nShow "${c.name}" only in ${year}/${month}? Other months will hide it, but no records are deleted (switch back to "Every month" to show them again).`
      )
    ) {
      return;
    }
    setError(null);
    try {
      await patchCategoryVisibility(c.categoryId, {
        months: onlyThisMonth ? [yearMonth] : [],
      });
    } catch {
      setError("保存に失敗しました / Failed to save");
    }
  }

  if (!loaded || !selectedClass || !branchGrade) return null;

  const numDays = daysInMonth(year, month);
  const dayNumbers = Array.from({ length: numDays }, (_, i) => i + 1);

  const visibleCategories = categories.filter((c) => isCategoryActiveInMonth(c, yearMonth));
  // Spot activities used in other months that can be added to this one.
  const spotCandidates = categories.filter(
    (c) => c.months.length > 0 && !c.endedFrom && !c.months.includes(yearMonth)
  );
  const endedCategories = categories.filter((c) => c.endedFrom);
  const removeTargetIsSpotMonth = !!removeTarget && removeTarget.months.length > 1;

  return (
    <main className="min-h-screen p-4 sm:p-6 flex flex-col gap-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold page-title">{branch} 専門コーチ</h1>
          <p className="text-xs text-gray-400">{branch} Specialist Coach</p>
          <p className="text-sm text-gray-500 print:hidden">
            編集できるのは{branch}の全学年です。チェックした日だけ人数を入力できます
            <span className="block text-xs">
              All {branch} grades are editable. The count can only be entered on days that
              are checked
            </span>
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
              (window.location.href = `/api/export/specialist?branch=${encodeURIComponent(
                branch
              )}&month=${yearMonth}`)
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
        {branch} {year}年{month}月
      </p>

      {error && (
        <div className="flex flex-col items-center gap-2">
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
      ) : (
        <div className="overflow-x-auto border border-gray-300 rounded-xl">
          <table className="text-sm border-collapse min-w-max print-table-specialist">
            <thead>
              <tr>
                <th className="sticky left-0 bg-gray-100 border border-gray-300 px-3 py-1 text-left whitespace-nowrap z-10 w-28">
                  項目
                  <span className="block text-[9px] font-normal text-gray-400">Item</span>
                </th>
                <th className="sticky left-28 bg-gray-100 border border-gray-300 px-2 py-1 text-center whitespace-nowrap z-10 w-10">
                  学年
                </th>
                {dayNumbers.map((day) => {
                  const dow = new Date(year, month - 1, day).getDay();
                  const isWeekend = dow === 0 || dow === 6;
                  return (
                    <th
                      key={day}
                      className={`border border-gray-300 px-1 py-1 text-center w-14 ${
                        isWeekend ? "bg-orange-50 text-orange-700" : "bg-gray-50"
                      }`}
                    >
                      <div>{day}</div>
                      <div className="text-[10px] font-normal">
                        {WEEKDAY_LABELS[dow]}
                      </div>
                    </th>
                  );
                })}
                <th className="border border-gray-300 px-2 py-2 bg-green-50 text-green-800 w-14 whitespace-nowrap">
                  回数
                  <span className="block text-[9px] font-normal">Days</span>
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-green-50 text-green-800 w-14 whitespace-nowrap">
                  人数計
                  <span className="block text-[9px] font-normal">Total</span>
                </th>
                <th className="border border-gray-300 px-2 py-2 bg-emerald-100 text-emerald-900 w-16 whitespace-nowrap">
                  全学年
                  <br />
                  合計
                  <span className="block text-[9px] font-normal">All Grades</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleCategories.length === 0 ? (
                <tr>
                  <td
                    colSpan={dayNumbers.length + 5}
                    className="text-center text-gray-400 text-sm py-6 border border-gray-300"
                  >
                    まだ項目がありません。下から追加してください。
                    <span className="block text-xs">No items yet — add one below</span>
                  </td>
                </tr>
              ) : (
                visibleCategories.map((c, ci) => {
                  const zebra = ci % 2 === 1;

                  // Precompute each grade's monthly participant total up
                  // front so they can be summed into a single combined
                  // 長+中+少 total for this category alone. Every grade is
                  // now live-editable, so draftCounts (populated for all
                  // three at load, kept current as any row is edited) is
                  // always the right source -- no grade is a special case.
                  const gradeCountTotals: Record<Row, number> = { 長: 0, 中: 0, 少: 0, 最: 0 };
                  for (const g of ROWS) {
                    for (const day of dayNumbers) {
                      const date = `${year}-${pad2(month)}-${pad2(day)}`;
                      const key = cellKey(c.categoryId, g, date);
                      const draft = draftCounts[key] ?? "";
                      if (draft !== "") gradeCountTotals[g] += Number(draft) || 0;
                    }
                  }
                  const categoryCountTotal = ROWS.reduce(
                    (sum, g) => sum + gradeCountTotals[g],
                    0
                  );

                  return (
                    <Fragment key={c.categoryId}>
                      {ROWS.map((g, gi) => {
                        const isMine = g === myGrade;
                        const key = cellKey(c.categoryId, g);
                        const dates = checkedDates[key] ?? new Set<string>();
                        // 最 has no "checked" concept -- count days with a
                        // manually-entered number instead, so 回数 still
                        // means something for this row.
                        const daysCount =
                          g === "最"
                            ? dayNumbers.filter((day) => {
                                const date = `${year}-${pad2(month)}-${pad2(day)}`;
                                return (draftCounts[cellKey(c.categoryId, g, date)] ?? "") !== "";
                              }).length
                            : dates.size;
                        const countTotal = gradeCountTotals[g];
                        return (
                          <tr
                            key={`${c.categoryId}-${g}`}
                            className={isMine ? "bg-green-50/60" : zebra ? "bg-gray-50/50" : ""}
                          >
                            {gi === 0 && (
                              <td
                                rowSpan={ROWS.length}
                                className={`sticky left-0 border border-gray-300 px-2 py-1 whitespace-nowrap align-top ${
                                  zebra ? "bg-gray-50" : "bg-white"
                                }`}
                              >
                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    value={nameDrafts[c.categoryId] ?? ""}
                                    disabled={savingNameId === c.categoryId}
                                    onChange={(e) =>
                                      setNameDrafts((prev) => ({
                                        ...prev,
                                        [c.categoryId]: e.target.value,
                                      }))
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") e.currentTarget.blur();
                                    }}
                                    onBlur={(e) => saveNameEdit(c.categoryId, e.target.value)}
                                    className="w-20 bg-transparent outline-none focus:bg-blue-50 rounded px-1"
                                  />
                                  <button
                                    onClick={() => requestRemove(c)}
                                    aria-label={
                                      c.months.length > 0
                                        ? `${c.name}をこの月から外す`
                                        : `${c.name}を終了`
                                    }
                                    className="text-gray-300 hover:text-red-500 text-xs px-1 print:hidden"
                                  >
                                    ✕
                                  </button>
                                </div>
                                {c.months.length > 0 && (
                                  <span className="inline-block mt-0.5 ml-1 rounded-full bg-amber-100 text-amber-800 px-1.5 py-px text-[9px] font-semibold">
                                    この月のみ / Spot
                                  </span>
                                )}

                                {unitEditDrafts[c.categoryId] ? (
                                  <div className="flex flex-col gap-1 mt-1 bg-emerald-50/60 border border-emerald-100 rounded-lg px-2 py-1.5 print:hidden">
                                    <input
                                      type="text"
                                      value={unitEditDrafts[c.categoryId].unit}
                                      placeholder="単位（例：回）/ Unit"
                                      onChange={(e) =>
                                        setUnitEditDrafts((prev) => ({
                                          ...prev,
                                          [c.categoryId]: { ...prev[c.categoryId], unit: e.target.value },
                                        }))
                                      }
                                      className="w-24 rounded border border-gray-300 px-1.5 py-0.5 text-xs outline-none focus:border-emerald-500"
                                    />
                                    {unitEditDrafts[c.categoryId].unit.trim() && (
                                      <div className="flex flex-col gap-0.5 text-[10px] text-gray-600">
                                        {(["long", "chu", "sho"] as const).map((k, i) => (
                                          <label key={k} className="flex items-center gap-1">
                                            {["年長", "年中", "年少"][i]}
                                            <input
                                              type="number"
                                              min={0}
                                              step="0.1"
                                              value={unitEditDrafts[c.categoryId][k]}
                                              onChange={(e) =>
                                                setUnitEditDrafts((prev) => ({
                                                  ...prev,
                                                  [c.categoryId]: { ...prev[c.categoryId], [k]: e.target.value },
                                                }))
                                              }
                                              className="w-10 rounded border border-gray-300 px-1 py-0.5 text-xs text-center outline-none focus:border-emerald-500"
                                            />
                                          </label>
                                        ))}
                                      </div>
                                    )}
                                    <div className="flex items-center gap-1 text-[10px] text-gray-600">
                                      表示
                                      {([false, true] as const).map((only) => {
                                        const active = (c.months.length > 0) === only;
                                        return (
                                          <button
                                            key={String(only)}
                                            onClick={() => setCategoryType(c, only)}
                                            className={`rounded-full px-1.5 py-px border ${
                                              active
                                                ? "bg-brand-600 border-brand-600 text-white"
                                                : "bg-white border-gray-300 text-gray-500"
                                            }`}
                                          >
                                            {only ? "この月のみ" : "毎月"}
                                          </button>
                                        );
                                      })}
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <button
                                        onClick={() => saveUnitEdit(c.categoryId)}
                                        disabled={savingUnitId === c.categoryId}
                                        className="text-[10px] font-semibold text-emerald-700 disabled:opacity-40"
                                      >
                                        保存 / Save
                                      </button>
                                      <button
                                        onClick={() => closeUnitEdit(c.categoryId)}
                                        disabled={savingUnitId === c.categoryId}
                                        className="text-[10px] text-gray-400"
                                      >
                                        キャンセル / Cancel
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() => openUnitEdit(c)}
                                    className="text-[10px] text-gray-400 hover:text-emerald-700 print:hidden mt-0.5"
                                  >
                                    {c.unit ? `単位：${c.unit}（編集）` : "＋単位を設定 / Set unit"}
                                  </button>
                                )}
                              </td>
                            )}
                            <td
                              className={`sticky left-28 border border-gray-300 px-2 py-1 text-center whitespace-nowrap ${
                                isMine ? "bg-green-50/60 font-bold text-green-800" : zebra ? "bg-gray-50" : "bg-white"
                              }`}
                            >
                              {g}
                            </td>
                            {dayNumbers.map((day) => {
                              const date = `${year}-${pad2(month)}-${pad2(day)}`;
                              const dow = new Date(year, month - 1, day).getDay();
                              const isWeekend = dow === 0 || dow === 6;
                              const countKey = cellKey(c.categoryId, g, date);
                              const isBusy = busyCellKey === countKey;
                              const draft = draftCounts[countKey] ?? "";

                              // 最 has no roster/attendance behind it, so its
                              // "checked" state is local-only (saiChecked) —
                              // but the checkbox-then-number flow otherwise
                              // matches 長/中/少 below, uncapped since there's
                              // no roster total to cap against.
                              if (g === "最") {
                                const isSaiChecked = saiChecked.has(countKey);
                                return (
                                  <td
                                    key={day}
                                    className={`text-center border border-gray-300 py-1 ${
                                      isWeekend ? "bg-orange-50/60" : ""
                                    }`}
                                  >
                                    <div className="flex flex-col items-center gap-0.5">
                                      <input
                                        type="checkbox"
                                        checked={isSaiChecked}
                                        disabled={isBusy}
                                        onChange={() => toggleSaiChecked(c.categoryId, date, countKey)}
                                        className="w-3.5 h-3.5 accent-green-600 cursor-pointer"
                                      />
                                      {isSaiChecked && (
                                        <input
                                          type="number"
                                          min={0}
                                          value={draft}
                                          disabled={isBusy}
                                          onChange={(e) =>
                                            setDraftCounts((prev) => ({
                                              ...prev,
                                              [countKey]: e.target.value,
                                            }))
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") e.currentTarget.blur();
                                          }}
                                          onBlur={(e) =>
                                            commitCount(c.categoryId, g, date, e.target.value, Infinity)
                                          }
                                          className="w-6 bg-transparent text-center text-xs font-semibold outline-none focus:bg-white/60 rounded disabled:text-gray-300 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                        />
                                      )}
                                    </div>
                                  </td>
                                );
                              }

                              const isChecked = dates.has(date);
                              const total = presentTotals[g]?.[date] ?? 0;
                              // Deliberately also disabled when total===0 (no
                              // 出席 recorded for this class/date yet) — the
                              // headcount is "participants out of kids
                              // present," so it can't mean anything until
                              // today's attendance has actually been taken.
                              const countDisabled = !isChecked || total === 0 || isBusy;

                              return (
                                <td
                                  key={day}
                                  className={`text-center border border-gray-300 py-1 ${
                                    isWeekend ? "bg-orange-50/60" : ""
                                  }`}
                                >
                                  <div className="flex flex-col items-center gap-0.5">
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      disabled={isBusy}
                                      onChange={() => toggleChecked(c.categoryId, g, date)}
                                      className="w-3.5 h-3.5 accent-green-600 cursor-pointer"
                                    />
                                    {isChecked && (
                                      <div className="flex items-center justify-center gap-px whitespace-nowrap">
                                        <input
                                          type="number"
                                          min={0}
                                          max={total}
                                          value={draft}
                                          disabled={countDisabled}
                                          placeholder={total === 0 ? "-" : "0"}
                                          onChange={(e) =>
                                            setDraftCounts((prev) => ({
                                              ...prev,
                                              [countKey]: e.target.value,
                                            }))
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") e.currentTarget.blur();
                                          }}
                                          onBlur={(e) =>
                                            commitCount(c.categoryId, g, date, e.target.value, total)
                                          }
                                          className="w-6 bg-transparent text-right text-xs font-semibold outline-none focus:bg-white/60 rounded disabled:text-gray-300 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                        />
                                        {total > 0 && (
                                          <span className="text-gray-400 text-xs">/{total}</span>
                                        )}
                                      </div>
                                    )}
                                    {/* 3rd line -- only for categories with a unit set, entirely
                                        separate from the headcount line above: its own saved
                                        value, its own default, no cap (same free-entry spirit as
                                        the 最 row). */}
                                    {isChecked && c.unit && (
                                      <div className="flex items-center justify-center gap-px whitespace-nowrap bg-emerald-50 rounded px-0.5">
                                        <input
                                          type="number"
                                          min={0}
                                          step="0.1"
                                          value={draftUnitCounts[countKey] ?? ""}
                                          disabled={isBusy}
                                          placeholder="0"
                                          onChange={(e) =>
                                            setDraftUnitCounts((prev) => ({
                                              ...prev,
                                              [countKey]: e.target.value,
                                            }))
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") e.currentTarget.blur();
                                          }}
                                          onBlur={(e) => commitUnitCount(c.categoryId, g, date, e.target.value)}
                                          className="w-6 bg-transparent text-right text-xs font-bold text-emerald-700 outline-none focus:bg-white/60 rounded disabled:text-gray-300 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                        />
                                        <span className="text-emerald-600 text-[10px] font-semibold">
                                          {c.unit}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                </td>
                              );
                            })}
                            <td
                              className={`text-center border border-gray-300 font-semibold ${
                                isMine ? "text-green-700" : "text-gray-400"
                              }`}
                            >
                              {daysCount > 0 ? daysCount : ""}
                            </td>
                            <td
                              className={`text-center border border-gray-300 font-semibold ${
                                isMine ? "text-green-700" : "text-gray-400"
                              }`}
                            >
                              {countTotal > 0 ? countTotal : ""}
                            </td>
                            {gi === 0 && (
                              <td
                                rowSpan={ROWS.length}
                                className="text-center border border-gray-300 font-bold text-emerald-800 bg-emerald-50 align-middle"
                              >
                                {categoryCountTotal > 0 ? categoryCountTotal : ""}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-col items-center gap-2 print:hidden">
        <div className="flex items-center gap-2 flex-wrap justify-center">
          <input
            type="text"
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addCategory();
            }}
            placeholder="新しい項目名（例：体操）/ New item name (e.g. Gymnastics)"
            disabled={addingCategory}
            className="rounded-full border border-gray-300 px-4 py-2 text-sm w-56"
          />
          <input
            type="text"
            value={newCategoryUnit}
            onChange={(e) => setNewCategoryUnit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addCategory();
            }}
            placeholder="単位（任意・例：時間、回）/ Unit (optional, e.g. 時間, 回)"
            disabled={addingCategory}
            className="rounded-full border border-gray-300 px-4 py-2 text-sm w-64"
          />
          <div className="flex rounded-full border border-gray-300 overflow-hidden text-xs font-semibold">
            {([false, true] as const).map((only) => (
              <button
                key={String(only)}
                type="button"
                onClick={() => setNewCategoryOnlyThisMonth(only)}
                disabled={addingCategory}
                className={`px-3 py-1.5 leading-tight ${
                  newCategoryOnlyThisMonth === only
                    ? "bg-brand-600 text-white"
                    : "bg-white text-gray-500"
                }`}
              >
                {only ? `${month}月のみ` : "毎月"}
                <span className="block text-[9px] font-normal opacity-80">
                  {only ? "This month only" : "Every month"}
                </span>
              </button>
            ))}
          </div>
          <button
            onClick={addCategory}
            disabled={
              addingCategory ||
              !newCategoryName.trim() ||
              (!!newCategoryUnit.trim() &&
                (newCategoryDefaults.long === "" ||
                  newCategoryDefaults.chu === "" ||
                  newCategoryDefaults.sho === ""))
            }
            className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm px-4 py-2 text-sm font-semibold disabled:opacity-40"
          >
            ＋ 追加 / Add
          </button>
        </div>
        {newCategoryUnit.trim() && (
          <div className="flex items-center gap-4 flex-wrap justify-center bg-emerald-50/60 border border-emerald-100 rounded-xl px-4 py-2">
            <p className="text-xs text-emerald-800 font-semibold">
              チェックした日の初期値 / Default when checked:
            </p>
            {(["long", "chu", "sho"] as const).map((k, i) => (
              <label key={k} className="flex items-center gap-1.5 text-xs text-gray-600">
                {["年長", "年中", "年少"][i]}
                <input
                  type="number"
                  min={0}
                  step="0.1"
                  value={newCategoryDefaults[k]}
                  onChange={(e) =>
                    setNewCategoryDefaults((prev) => ({ ...prev, [k]: e.target.value }))
                  }
                  className="w-14 rounded-md border border-gray-300 px-2 py-1 text-sm text-center outline-none focus:border-green-500"
                />
                <span className="text-gray-400">{newCategoryUnit.trim()}</span>
              </label>
            ))}
          </div>
        )}

        {spotCandidates.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap justify-center">
            <p className="text-xs text-gray-600">
              以前の「この月のみ」項目を{month}月に追加
              <span className="block text-[10px] text-gray-400">
                Add a past one-month item to this month
              </span>
            </p>
            <div className="w-44">
              <Select
                value={spotToAddId}
                onChange={setSpotToAddId}
                options={spotCandidates.map((c) => ({ value: c.categoryId, label: c.name }))}
                placeholder="項目を選択 / Select"
                disabled={addingSpot}
                aria-label="追加する項目 / Item to add"
                className="w-full flex items-center justify-between gap-1 rounded-full border border-gray-300 px-4 py-2 text-sm bg-white"
              />
            </div>
            <button
              onClick={addSpotToThisMonth}
              disabled={addingSpot || !spotToAddId}
              className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm px-4 py-2 text-sm font-semibold disabled:opacity-40"
            >
              ＋ 追加 / Add
            </button>
          </div>
        )}

        {endedCategories.length > 0 && (
          <div className="flex flex-col items-center gap-2 mt-2">
            <button
              onClick={() => setShowEnded((v) => !v)}
              className="text-xs text-gray-500 underline"
            >
              {showEnded ? "▲" : "▼"} 終了した項目（{endedCategories.length}）/ Ended items
            </button>
            {showEnded && (
              <div className="flex flex-col gap-2 w-full max-w-md">
                {endedCategories.map((c) => {
                  const [ey, em] = c.endedFrom.split("-").map(Number);
                  return (
                    <div
                      key={c.categoryId}
                      className="flex items-center justify-between gap-3 border border-gray-300 rounded-xl px-4 py-2"
                    >
                      <div className="text-sm">
                        {c.name}
                        <span className="block text-[10px] text-gray-400">
                          {ey}年{em}月から非表示（記録は保存されています）/ Hidden from{" "}
                          {ey}/{em} (records kept)
                        </span>
                      </div>
                      <button
                        onClick={() => restoreCategory(c)}
                        disabled={restoringId === c.categoryId}
                        className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm px-4 py-1.5 text-xs font-semibold disabled:opacity-40 shrink-0"
                      >
                        復元 / Restore
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {removeTarget && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50 print:hidden"
          onClick={() => !removing && setRemoveTarget(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-bold text-lg text-center">
              {removeTargetIsSpotMonth ? `${month}月から外す` : `${year}年${month}月から終了`}
              <span className="block text-sm font-normal text-gray-500">
                {removeTargetIsSpotMonth ? "Remove from this month" : "End this item"}
              </span>
            </h2>
            <p className="text-sm text-gray-700">
              「{removeTarget.name}」を
              {removeTargetIsSpotMonth
                ? `${year}年${month}月の表から外します。`
                : `${year}年${month}月以降の表から外します（${branch}の全学年）。`}
              記録は削除されず、いつでも元に戻せます。
              <span className="block text-xs text-gray-500 mt-1">
                {removeTargetIsSpotMonth
                  ? `"${removeTarget.name}" will be removed from ${year}/${month}. `
                  : `"${removeTarget.name}" will be hidden from ${year}/${month} onward for all ${branch} grades; earlier months still show it. `}
                No records are deleted, and it can be restored anytime.
              </span>
            </p>
            <label className="flex flex-col gap-1 text-sm">
              確認のため項目名「{removeTarget.name}」を入力してください
              <span className="text-xs font-normal text-gray-500">
                Type the item name to confirm
              </span>
              <input
                type="text"
                value={removeConfirmText}
                onChange={(e) => setRemoveConfirmText(e.target.value)}
                autoFocus
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setRemoveTarget(null)}
                disabled={removing}
                className="rounded-full bg-gray-100 text-gray-600 py-2.5 font-semibold disabled:opacity-40"
              >
                キャンセル / Cancel
              </button>
              <button
                onClick={() => confirmRemove(removeTarget)}
                disabled={removing || removeConfirmText.trim() !== removeTarget.name.trim()}
                className="rounded-full bg-red-600 text-white py-2.5 font-semibold disabled:opacity-40"
              >
                {removeTargetIsSpotMonth ? "外す / Remove" : "終了 / End"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
