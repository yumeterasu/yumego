"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSelectedClass } from "@/hooks/useSelectedClass";
import { useExtraClasses } from "@/hooks/useExtraClasses";
import { CLASSES, classNameToBranchGrade, classNameToEnglish } from "@/lib/classes";
import { apiFetch, SessionExpiredError } from "@/lib/apiFetch";
import { SkeletonBlock } from "@/components/Skeleton";
import type { Student, StudentLocation } from "@/lib/sheets";
import Select from "@/components/Select";

type AddMode = "single" | "bulk";

/**
 * Strips a stray leading/trailing quote mark picked up when a browser
 * pastes a spreadsheet cell that itself contained a line break -- clipboard
 * TSV export wraps such a cell in quotes per CSV escaping rules, and
 * pasting "as plain text" carries the literal quote characters along
 * instead of unescaping them. Real names never intentionally start/end
 * with a quote mark. (sheets.ts applies this too, server-side, as the
 * authoritative pass -- this copy just keeps the preview list clean.)
 */
function stripStrayQuotes(s: string): string {
  return s.replace(/^["“”]+/, "").replace(/["“”]+$/, "").trim();
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}
function todayDateString() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Parses the bulk-add textarea: one student per line. Accepts either a
 * straight paste of two adjacent spreadsheet columns (kanji + English,
 * which browsers paste as tab-separated) or manually typed "漢字,English"
 * (English optional either way).
 */
function parseBulkNames(text: string): { nameKanji: string; nameEnglish: string }[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const sepIdx = line.includes("\t") ? line.indexOf("\t") : line.indexOf(",");
      if (sepIdx === -1) return { nameKanji: stripStrayQuotes(line), nameEnglish: "" };
      return {
        nameKanji: stripStrayQuotes(line.slice(0, sepIdx)),
        nameEnglish: stripStrayQuotes(line.slice(sepIdx + 1)),
      };
    })
    .filter((s) => s.nameKanji.length > 0);
}

/**
 * Parses the bulk-add textarea for a "名前" column copied straight out of a
 * roster where each cell has kanji and romaji on two lines (an Alt+Enter
 * line break inside the cell) -- pasting that whole column as plain text
 * loses the cell boundaries and becomes a flat sequence of lines, so every
 * pair of lines (kanji, then romaji) is treated as one student.
 */
function parseBulkNamesTwoLine(text: string): { nameKanji: string; nameEnglish: string }[] {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const result: { nameKanji: string; nameEnglish: string }[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    if (!lines[i]) continue;
    result.push({
      nameKanji: stripStrayQuotes(lines[i]),
      nameEnglish: stripStrayQuotes(lines[i + 1] ?? ""),
    });
  }
  return result;
}

/** Normalizes one 生年月日 line to "YYYY-MM-DD". Accepts /, -, or . as the
 *  separator and single- or double-digit month/day (e.g. "2020/4/8" as well
 *  as "2020-04-08"). Returns "" if the line is blank or unrecognized. */
function normalizeBirthDate(raw: string): string {
  const m = raw.trim().match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  if (!m) return "";
  const [, y, mo, d] = m;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Splits the optional 生年月日 textarea into one raw line per row, meant to
 * line up 1:1 with the name list above it (e.g. pasting the "生年月日"
 * column straight out of an external roster, same row order). Deliberately
 * keeps blank lines in the MIDDLE as-is -- a specific row with no birth
 * date on file -- rather than filtering them out and shifting every
 * following row out of alignment; only a trailing blank line or two (a
 * common paste artifact) gets dropped.
 */
function splitBulkBirthDateLines(text: string): string[] {
  const rawLines = text.split("\n").map((l) => l.trim());
  while (rawLines.length && rawLines[rawLines.length - 1] === "") rawLines.pop();
  return rawLines;
}

/** Free, no-API-key map preview embed (OpenStreetMap's official iframe export). */
function osmEmbedUrl(lat: number, lng: number): string {
  const delta = 0.004; // roughly a few hundred meters of context around the pin
  const bbox = `${lng - delta},${lat - delta},${lng + delta},${lat + delta}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lng}`;
}

export default function StudentsPage() {
  const router = useRouter();
  const { selectedClass, loaded } = useSelectedClass();
  const { activeClasses, enNames: extraClassEnNames } = useExtraClasses();
  const allClassNames = [
    ...CLASSES,
    ...activeClasses.map((c) => `${c.branch}　${c.suffix}`),
  ];

  const [students, setStudents] = useState<Student[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [addMode, setAddMode] = useState<AddMode>("single");
  const [nameKanji, setNameKanji] = useState("");
  const [nameEnglish, setNameEnglish] = useState("");
  // 生年月日 -- optional, "" = not on file (same as the bulk-add/edit paths).
  const [birthDate, setBirthDate] = useState("");
  // 入園日 -- defaults to today (the common case: registering a student who
  // starts right away) but editable/clearable. "" means no restriction --
  // see Student.startDate for what setting it actually does.
  const [startDate, setStartDate] = useState(todayDateString);
  const [bulkText, setBulkText] = useState("");
  // For pasting a "名前" column where each cell has kanji+romaji on 2 lines
  // (e.g. the school's own roster spreadsheet) -- see parseBulkNamesTwoLine.
  const [bulkTwoLineMode, setBulkTwoLineMode] = useState(true);
  // Optional 生年月日 column, pasted separately (it's a non-adjacent column
  // in most rosters) -- one line per student, same row order as bulkText.
  // Also drives the batch's initial display order (oldest first) -- see
  // addStudentsBulk().
  const [bulkBirthDatesText, setBulkBirthDatesText] = useState("");
  const [saving, setSaving] = useState(false);

  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);

  // 並び替え — locked by default (no arrows shown, matching the plain
  // roster look). 並び替え button unlocks the ▲▼ arrows; swaps only touch
  // local state while unlocked (no network calls per click) until 保存
  // commits the final order in one write, or キャンセル discards it and
  // restores the snapshot taken when unlocking.
  const [reorderMode, setReorderMode] = useState(false);
  const [reorderSnapshot, setReorderSnapshot] = useState<Student[] | null>(null);
  const [reorderSaving, setReorderSaving] = useState(false);

  // 名前の修正 — takes effect everywhere the name is shown, since every
  // page reads nameKanji/nameEnglish/nameHiragana live from the same
  // Students row. nameHiragana starts out auto-filled (best-effort, from
  // nameEnglish via romajiToHiragana() at registration time) -- this is
  // where the operator corrects it if the guess was wrong.
  const [editNameModal, setEditNameModal] = useState<{
    studentId: string;
    nameKanji: string;
    nameEnglish: string;
    nameHiragana: string;
    birthDate: string;
    startDate: string;
    endDate: string;
  } | null>(null);
  const [editNameSaving, setEditNameSaving] = useState(false);
  const [editNameError, setEditNameError] = useState<string | null>(null);

  // クラス変更 — a real transfer to a different class (not withdraw+re-add).
  const [moveClassModal, setMoveClassModal] = useState<{
    studentId: string;
    nameKanji: string;
    targetClass: string;
  } | null>(null);
  const [moveClassSaving, setMoveClassSaving] = useState(false);
  const [moveClassError, setMoveClassError] = useState<string | null>(null);

  // 送迎バス住所登録 — per-student home address, geocoded server-side.
  // Permanent/stable info, unlike 通学方法 which now lives entirely on
  // 送迎管理 (see 月次バスパターン there) since it turned out to change
  // month to month, sometimes week to week -- not something to gate off
  // this page anymore.
  const [addressModal, setAddressModal] = useState<{
    studentId: string;
    nameKanji: string;
    input: string;
  } | null>(null);
  const [addressLoading, setAddressLoading] = useState(false);
  const [addressLookingUp, setAddressLookingUp] = useState(false);
  const [addressSaving, setAddressSaving] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  // Result of "Look up" -- not saved yet until 保存 is pressed separately.
  const [pendingResult, setPendingResult] = useState<{
    address: string;
    lat: number;
    lng: number;
    displayName: string;
  } | null>(null);
  const [addressConfirmRemove, setAddressConfirmRemove] = useState(false);
  const [savedLocation, setSavedLocation] = useState<StudentLocation | null>(null);
  // For the roster list itself -- which students already have an address
  // saved, and what it is, so that's visible without opening each one.
  const [locationsByStudent, setLocationsByStudent] = useState<Record<string, StudentLocation>>(
    {}
  );
  const [showInactive, setShowInactive] = useState(false);
  const [inactiveStudents, setInactiveStudents] = useState<Student[]>([]);
  const [loadingInactive, setLoadingInactive] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [deletingInactiveId, setDeletingInactiveId] = useState<string | null>(null);

  // 削除した生徒を完全に削除 (bulk) — otherwise the withdrawn list only
  // ever grows. No backup step (unlike Reset/全員削除) since these are
  // already-inactive entries with no bearing on current operation; use
  // バックアップのみ separately first if a copy is wanted.
  const [showPurgeModal1, setShowPurgeModal1] = useState(false);
  const [showPurgeModal2, setShowPurgeModal2] = useState(false);
  const [purgeStage, setPurgeStage] = useState<"idle" | "deleting" | "done" | "error">("idle");
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purgeResult, setPurgeResult] = useState<{ studentId: string; nameKanji: string }[] | null>(
    null
  );

  // End-of-term Reset: two-step confirm, then backup-download-then-delete.
  // Backup-only, no delete -- separate from the Reset flow below.
  const [backupAllStage, setBackupAllStage] = useState<
    "idle" | "downloading" | "done" | "error"
  >("idle");
  const [backupAllError, setBackupAllError] = useState<string | null>(null);

  const [showResetModal1, setShowResetModal1] = useState(false);
  const [showResetModal2, setShowResetModal2] = useState(false);
  const [resetStage, setResetStage] = useState<
    "idle" | "backing-up" | "deleting" | "done" | "error"
  >("idle");
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetResult, setResetResult] = useState<{
    studentsRemoved: number;
    scheduleRowsDeleted: number;
    headcountRowsDeleted: number;
  } | null>(null);

  // Same idea, scoped to 専門コーチ only -- roster stays untouched (e.g.
  // when a class's students are moving elsewhere, not being withdrawn).
  const [showCoachResetModal1, setShowCoachResetModal1] = useState(false);
  const [showCoachResetModal2, setShowCoachResetModal2] = useState(false);
  const [coachResetStage, setCoachResetStage] = useState<
    "idle" | "backing-up" | "deleting" | "done" | "error"
  >("idle");
  const [coachResetError, setCoachResetError] = useState<string | null>(null);
  const [coachResetResult, setCoachResetResult] = useState<{
    scheduleRowsDeleted: number;
    headcountRowsDeleted: number;
  } | null>(null);

  useEffect(() => {
    if (!loaded) return;
    if (!selectedClass) {
      router.replace("/");
      return;
    }
    loadStudents(selectedClass);
    loadLocations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, selectedClass]);

  async function loadLocations() {
    try {
      const res = await fetch("/api/students/location");
      if (!res.ok) return;
      const data = await res.json();
      const map: Record<string, StudentLocation> = {};
      for (const loc of (data.locations ?? []) as StudentLocation[]) map[loc.studentId] = loc;
      setLocationsByStudent(map);
    } catch {
      // non-critical -- the roster just won't show address previews
    }
  }

  async function loadStudents(className: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(
        `/api/students?class=${encodeURIComponent(className)}`
      );
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      setStudents(data.students ?? []);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setError("__SESSION_EXPIRED__");
      } else {
        setError("生徒一覧の取得に失敗しました / Failed to load students");
      }
    } finally {
      setLoading(false);
    }
  }

  async function loadInactiveStudents(className: string) {
    setLoadingInactive(true);
    try {
      const res = await apiFetch(
        `/api/students?class=${encodeURIComponent(className)}&includeInactive=true`
      );
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      const all: Student[] = data.students ?? [];
      setInactiveStudents(all.filter((s) => !s.active));
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setError("__SESSION_EXPIRED__");
      } else {
        setError("非表示の生徒一覧の取得に失敗しました / Failed to load withdrawn students");
      }
    } finally {
      setLoadingInactive(false);
    }
  }

  function toggleShowInactive() {
    const next = !showInactive;
    setShowInactive(next);
    if (next && selectedClass) loadInactiveStudents(selectedClass);
  }

  async function handleAddSingle(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedClass || !nameKanji.trim()) return;

    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/students", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nameKanji: nameKanji.trim(),
          nameEnglish: nameEnglish.trim(),
          className: selectedClass,
          birthDate,
          startDate,
        }),
      });
      if (!res.ok) throw new Error("failed");

      setNameKanji("");
      setNameEnglish("");
      setBirthDate("");
      setStartDate(todayDateString());
      await loadStudents(selectedClass);
    } catch {
      setError("生徒の追加に失敗しました / Failed to add student");
    } finally {
      setSaving(false);
    }
  }

  const bulkNames = bulkTwoLineMode ? parseBulkNamesTwoLine(bulkText) : parseBulkNames(bulkText);
  // Optional -- an empty textarea means "no birth dates for this batch",
  // same as before this existed. Once anything is pasted there, every row
  // must line up with a valid date before 追加 is allowed (see
  // canSubmitBulk below), so a bad paste is caught here rather than after.
  const birthDatesProvided = bulkBirthDatesText.trim().length > 0;
  const bulkBirthDateRawLines = birthDatesProvided
    ? splitBulkBirthDateLines(bulkBirthDatesText)
    : [];
  const bulkParsed = bulkNames.map((n, i) => {
    const raw = bulkBirthDateRawLines[i] ?? "";
    return { ...n, birthDate: normalizeBirthDate(raw), birthDateRaw: raw };
  });
  const birthDateCountMismatch =
    birthDatesProvided && bulkBirthDateRawLines.length !== bulkNames.length;
  const birthDateProblemCount = birthDatesProvided
    ? bulkParsed.filter((p) => !p.birthDate).length
    : 0;
  const canSubmitBulk =
    bulkParsed.length > 0 &&
    !(birthDatesProvided && (birthDateCountMismatch || birthDateProblemCount > 0));

  async function handleAddBulk() {
    if (!selectedClass || !canSubmitBulk) return;

    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/students/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          className: selectedClass,
          startDate,
          students: bulkParsed.map(({ nameKanji, nameEnglish, birthDate }) => ({
            nameKanji,
            nameEnglish,
            birthDate,
          })),
        }),
      });
      if (!res.ok) throw new Error("failed");
      setBulkText("");
      setBulkBirthDatesText("");
      setStartDate(todayDateString());
      await loadStudents(selectedClass);
    } catch {
      setError("一括追加に失敗しました / Failed to bulk-add students");
    } finally {
      setSaving(false);
    }
  }

  function openEditName(student: Student) {
    setEditNameModal({
      studentId: student.studentId,
      nameKanji: student.nameKanji,
      nameEnglish: student.nameEnglish,
      nameHiragana: student.nameHiragana,
      birthDate: student.birthDate,
      startDate: student.startDate,
      endDate: student.endDate,
    });
    setEditNameError(null);
  }

  async function saveEditName() {
    if (!editNameModal || !editNameModal.nameKanji.trim()) return;
    setEditNameSaving(true);
    setEditNameError(null);
    try {
      const res = await fetch("/api/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: editNameModal.studentId,
          nameKanji: editNameModal.nameKanji.trim(),
          nameEnglish: editNameModal.nameEnglish.trim(),
          nameHiragana: editNameModal.nameHiragana.trim(),
          birthDate: editNameModal.birthDate,
          startDate: editNameModal.startDate,
          endDate: editNameModal.endDate,
        }),
      });
      if (!res.ok) throw new Error("failed");
      setStudents((prev) =>
        prev.map((s) =>
          s.studentId === editNameModal.studentId
            ? {
                ...s,
                nameKanji: editNameModal.nameKanji.trim(),
                nameEnglish: editNameModal.nameEnglish.trim(),
                nameHiragana: editNameModal.nameHiragana.trim(),
                birthDate: editNameModal.birthDate,
                startDate: editNameModal.startDate,
                endDate: editNameModal.endDate,
              }
            : s
        )
      );
      setEditNameModal(null);
    } catch {
      setEditNameError("保存に失敗しました / Failed to save");
    } finally {
      setEditNameSaving(false);
    }
  }

  function openMoveClass(student: Student) {
    const firstOther = allClassNames.find((c) => c !== selectedClass) ?? "";
    setMoveClassModal({
      studentId: student.studentId,
      nameKanji: student.nameKanji,
      targetClass: firstOther,
    });
    setMoveClassError(null);
  }

  async function saveMoveClass() {
    if (!moveClassModal || !moveClassModal.targetClass) return;
    setMoveClassSaving(true);
    setMoveClassError(null);
    try {
      const res = await fetch("/api/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: moveClassModal.studentId,
          moveToClassName: moveClassModal.targetClass,
        }),
      });
      if (!res.ok) throw new Error("failed");
      // They no longer belong on this class's roster once moved.
      setStudents((prev) => prev.filter((s) => s.studentId !== moveClassModal.studentId));
      setMoveClassModal(null);
    } catch {
      setMoveClassError("移動に失敗しました / Failed to move");
    } finally {
      setMoveClassSaving(false);
    }
  }

  async function handleWithdraw(student: Student) {
    if (
      !window.confirm(
        `${student.nameKanji} を削除しますか？（卒園・退会・登録ミスなど理由は問いません）\n\n一覧から見えなくなりますが、過去の出席記録は残ります。\n\nRemove ${student.nameKanji}? (For any reason — graduated, withdrew, entered by mistake, etc.) They'll disappear from the roster, but past attendance stays intact.`
      )
    ) {
      return;
    }
    setWithdrawingId(student.studentId);
    setError(null);
    try {
      const res = await fetch("/api/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: student.studentId, active: false }),
      });
      if (!res.ok) throw new Error("failed");
      setStudents((prev) => prev.filter((s) => s.studentId !== student.studentId));
    } catch {
      setError("更新に失敗しました / Failed to update");
    } finally {
      setWithdrawingId(null);
    }
  }

  // 並び替え — the school lines students up by birthdate (or whatever
  // order they prefer), which nothing else in the sheet captures, and a
  // newly-enrolled child needs to slot in mid-list rather than always
  // landing at the bottom. Locked by default (no arrows); 並び替え unlocks
  // them and snapshots the current order for a possible キャンセル. Every
  // swap while unlocked only rearranges local state -- nothing is written
  // until 保存, which commits the whole final order in one request and
  // locks back down (see saveReorder/cancelReorder below).
  function startReorder() {
    setReorderSnapshot(students);
    setReorderMode(true);
  }

  // 生年月日順に並べる — oldest first (ascending birthDate, same convention
  // as the bulk-import auto-sort); students with no birthDate on file go to
  // the very top instead of being scattered by array order, so they're the
  // first thing the operator notices and can go fix. Lands in the same
  // unlocked 並び替え state as startReorder() -- still just a proposal
  // until 保存 is pressed, キャンセル discards it like any other reorder.
  function startBirthDateSort() {
    const sorted = [...students].sort((a, b) => {
      if (!a.birthDate && !b.birthDate) return 0;
      if (!a.birthDate) return -1;
      if (!b.birthDate) return 1;
      return a.birthDate.localeCompare(b.birthDate);
    });
    setReorderSnapshot(students);
    setStudents(sorted);
    setReorderMode(true);
  }

  function moveLocalOrder(index: number, direction: "up" | "down") {
    const neighborIndex = direction === "up" ? index - 1 : index + 1;
    if (neighborIndex < 0 || neighborIndex >= students.length) return;
    setStudents((prev) => {
      const next = [...prev];
      [next[index], next[neighborIndex]] = [next[neighborIndex], next[index]];
      return next;
    });
  }

  function cancelReorder() {
    if (reorderSnapshot) setStudents(reorderSnapshot);
    setReorderSnapshot(null);
    setReorderMode(false);
    setError(null);
  }

  async function saveReorder() {
    setReorderSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/students/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentIds: students.map((s) => s.studentId) }),
      });
      if (!res.ok) throw new Error("failed");
      setReorderSnapshot(null);
      setReorderMode(false);
    } catch {
      setError("並び替えの保存に失敗しました / Failed to save the new order");
    } finally {
      setReorderSaving(false);
    }
  }

  // Just the download, no delete afterward — for "I want the data but
  // don't want to reset anything" (same file /api/export/reset-backup
  // already produces for the Reset flow below).
  async function handleBackupAll() {
    if (!selectedClass) return;
    setBackupAllStage("downloading");
    setBackupAllError(null);
    try {
      const backupRes = await fetch(
        `/api/export/reset-backup?class=${encodeURIComponent(selectedClass)}`
      );
      if (!backupRes.ok) throw new Error("backup failed");
      const blob = await backupRes.blob();
      if (blob.size === 0) throw new Error("empty backup");

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${selectedClass.replace(/\s+/g, "_")}_backup_${new Date()
        .toISOString()
        .slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupAllStage("done");
    } catch {
      setBackupAllStage("error");
      setBackupAllError("バックアップに失敗しました / Backup failed");
    }
  }

  // Step 1: fetch the backup as a blob and trigger a real local download —
  // only once that fetch genuinely succeeds (HTTP 200, non-empty body) do
  // we move on to the permanent-delete step. A plain `window.location.href`
  // navigation (used by the print/Excel buttons elsewhere) can't be
  // awaited or checked this way, which is why this flow uses fetch+blob
  // instead, even though the end result — a file landing in Downloads —
  // looks the same to the user.
  async function handleReset() {
    if (!selectedClass) return;
    setResetStage("backing-up");
    setResetError(null);
    try {
      const backupRes = await fetch(
        `/api/export/reset-backup?class=${encodeURIComponent(selectedClass)}`
      );
      if (!backupRes.ok) throw new Error("backup failed");
      const blob = await backupRes.blob();
      if (blob.size === 0) throw new Error("empty backup");

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${selectedClass.replace(/\s+/g, "_")}_reset-backup_${new Date()
        .toISOString()
        .slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setResetStage("deleting");
      const resetRes = await fetch("/api/students/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ className: selectedClass }),
      });
      if (!resetRes.ok) throw new Error("reset failed");
      const data = await resetRes.json();
      setResetResult(data);
      setResetStage("done");
      setStudents([]);
    } catch {
      setResetStage("error");
      setResetError(
        "処理に失敗しました。バックアップが保存されていない場合、生徒やコーチの記録は削除されていません / Failed — if the backup wasn't saved, nothing was deleted"
      );
    }
  }

  async function handleCoachReset() {
    if (!selectedClass) return;
    setCoachResetStage("backing-up");
    setCoachResetError(null);
    try {
      const backupRes = await fetch(
        `/api/export/reset-backup?class=${encodeURIComponent(selectedClass)}`
      );
      if (!backupRes.ok) throw new Error("backup failed");
      const blob = await backupRes.blob();
      if (blob.size === 0) throw new Error("empty backup");

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${selectedClass.replace(/\s+/g, "_")}_coach-reset-backup_${new Date()
        .toISOString()
        .slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setCoachResetStage("deleting");
      const resetRes = await fetch("/api/students/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ className: selectedClass, rosterToo: false }),
      });
      if (!resetRes.ok) throw new Error("reset failed");
      const data = await resetRes.json();
      setCoachResetResult(data);
      setCoachResetStage("done");
    } catch {
      setCoachResetStage("error");
      setCoachResetError(
        "処理に失敗しました。バックアップが保存されていない場合、コーチの記録は削除されていません / Failed — if the backup wasn't saved, nothing was deleted"
      );
    }
  }

  async function handleRestore(student: Student) {
    setRestoringId(student.studentId);
    setError(null);
    try {
      const res = await fetch("/api/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: student.studentId, active: true }),
      });
      if (!res.ok) throw new Error("failed");
      setInactiveStudents((prev) => prev.filter((s) => s.studentId !== student.studentId));
      if (selectedClass) await loadStudents(selectedClass);
    } catch {
      setError("復帰に失敗しました / Failed to restore");
    } finally {
      setRestoringId(null);
    }
  }

  async function handleDeleteInactivePermanently(student: Student) {
    if (
      !window.confirm(
        `${student.nameKanji} を完全に削除しますか？この操作は元に戻せません（過去の出席記録などは残ります）\n\nPermanently delete ${student.nameKanji}? This cannot be undone (past attendance etc. is untouched).`
      )
    ) {
      return;
    }
    setDeletingInactiveId(student.studentId);
    setError(null);
    try {
      const res = await fetch(`/api/students?studentId=${encodeURIComponent(student.studentId)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("failed");
      setInactiveStudents((prev) => prev.filter((s) => s.studentId !== student.studentId));
    } catch {
      setError("完全削除に失敗しました / Failed to permanently delete");
    } finally {
      setDeletingInactiveId(null);
    }
  }

  async function handlePurgeAllInactive() {
    setPurgeStage("deleting");
    setPurgeError(null);
    try {
      const res = await fetch("/api/students/purge-inactive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ className: selectedClass }),
      });
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      setPurgeResult(data.removed ?? []);
      setInactiveStudents([]);
      setPurgeStage("done");
    } catch {
      setPurgeStage("error");
      setPurgeError("完全削除に失敗しました / Failed to permanently delete");
    }
  }

  async function openAddressModal(student: Student) {
    setAddressModal({
      studentId: student.studentId,
      nameKanji: student.nameKanji,
      input: "",
    });
    setAddressError(null);
    setPendingResult(null);
    setAddressConfirmRemove(false);
    setSavedLocation(null);
    setAddressLoading(true);
    try {
      const res = await fetch(
        `/api/students/location?studentId=${encodeURIComponent(student.studentId)}`
      );
      if (res.ok) {
        const data = await res.json();
        setSavedLocation(data.location ?? null);
        if (data.location) {
          setAddressModal({
            studentId: student.studentId,
            nameKanji: student.nameKanji,
            input: data.location.address,
          });
        }
      }
    } catch {
      // no saved address yet, or fetch failed — modal still usable to enter a new one
    } finally {
      setAddressLoading(false);
    }
  }

  async function lookupAddress() {
    if (!addressModal || !addressModal.input.trim()) return;
    setAddressLookingUp(true);
    setAddressError(null);
    setPendingResult(null);
    try {
      const res = await fetch("/api/students/location", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: addressModal.studentId,
          address: addressModal.input.trim(),
          mode: "lookup",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddressError(data.error ?? "検索に失敗しました / Look up failed");
        return;
      }
      setPendingResult({
        address: data.address,
        lat: data.lat,
        lng: data.lng,
        displayName: data.displayName,
      });
    } catch {
      setAddressError("検索に失敗しました / Look up failed");
    } finally {
      setAddressLookingUp(false);
    }
  }

  async function confirmSaveAddress() {
    if (!addressModal || !pendingResult) return;
    setAddressSaving(true);
    setAddressError(null);
    try {
      const res = await fetch("/api/students/location", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: addressModal.studentId,
          address: pendingResult.address,
          lat: pendingResult.lat,
          lng: pendingResult.lng,
          mode: "save",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddressError(data.error ?? "保存に失敗しました / Failed to save");
        return;
      }
      setSavedLocation(data.location);
      setLocationsByStudent((prev) => ({ ...prev, [addressModal.studentId]: data.location }));
      setPendingResult(null);
    } catch {
      setAddressError("保存に失敗しました / Failed to save");
    } finally {
      setAddressSaving(false);
    }
  }

  async function removeAddress() {
    if (!addressModal) return;
    setAddressSaving(true);
    setAddressError(null);
    try {
      const res = await fetch("/api/students/location", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: addressModal.studentId, address: null }),
      });
      if (!res.ok) throw new Error("failed");
      setSavedLocation(null);
      setAddressModal({ ...addressModal, input: "" });
      setPendingResult(null);
      setAddressConfirmRemove(false);
      setLocationsByStudent((prev) => {
        const next = { ...prev };
        delete next[addressModal.studentId];
        return next;
      });
    } catch {
      setAddressError("削除に失敗しました / Failed to delete");
    } finally {
      setAddressSaving(false);
    }
  }

  if (!loaded || !selectedClass) return null;

  // ExtraClass.kind === "headcount" classes have no student roster at all —
  // this whole page exists to manage one, so show a short explanation and
  // bounce back instead of an empty-roster add-student form.
  const isHeadcountClass =
    activeClasses.find((c) => `${c.branch}　${c.suffix}` === selectedClass)?.kind ===
    "headcount";
  if (isHeadcountClass) {
    return (
      <main className="min-h-screen p-6 max-w-5xl mx-auto flex flex-col gap-6">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-xl font-bold page-title">{selectedClass}｜生徒管理</h1>
            <p className="text-xs text-gray-500">
              {classNameToEnglish(selectedClass, extraClassEnNames)} · Student Management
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
          </div>
        </div>
        <div className="border rounded-xl p-4">
          <p className="text-gray-600 text-sm">
            このクラスは人数のみの記録のため、生徒登録は不要です。
            <span className="block text-xs text-gray-400 mt-1">
              This class records headcounts only — no student roster is needed.
            </span>
          </p>
        </div>
      </main>
    );
  }

  // Reset deletes Coach Schedule/Headcount by branch+grade, which only
  // exists for 長/中/少 classes — 小学生 has no grade row there, so hide
  // the button rather than let it fail on a class it can't ever resolve.
  const hasBranchGrade = classNameToBranchGrade(selectedClass) !== null;

  return (
    <main className="min-h-screen p-6 max-w-5xl mx-auto flex flex-col gap-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold page-title">{selectedClass}｜生徒管理</h1>
          <p className="text-xs text-gray-500">
            {classNameToEnglish(selectedClass, extraClassEnNames)} · Student Management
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
        </div>
      </div>

      <div className="border rounded-xl p-4 flex flex-col gap-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setAddMode("single")}
            className={`flex-1 rounded-full py-1.5 text-sm font-semibold ${
              addMode === "single"
                ? "bg-brand-600 text-white"
                : "bg-gray-100 text-gray-500"
            }`}
          >
            1人ずつ追加 / One at a time
          </button>
          <button
            type="button"
            onClick={() => setAddMode("bulk")}
            className={`flex-1 rounded-full py-1.5 text-sm font-semibold ${
              addMode === "bulk"
                ? "bg-brand-600 text-white"
                : "bg-gray-100 text-gray-500"
            }`}
          >
            まとめて追加 / Add many at once
          </button>
        </div>

        {addMode === "single" ? (
          <form onSubmit={handleAddSingle} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm">
              名前（漢字）
              <span className="text-xs font-normal text-gray-500">Name (Kanji)</span>
              <input
                value={nameKanji}
                onChange={(e) => setNameKanji(e.target.value)}
                className="border rounded px-3 py-2"
                placeholder="山田 太郎"
                required
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              英語名（任意）
              <span className="text-xs font-normal text-gray-500">English name (optional)</span>
              <input
                value={nameEnglish}
                onChange={(e) => setNameEnglish(e.target.value)}
                className="border rounded px-3 py-2"
                placeholder="TARO YAMADA"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              生年月日（任意）
              <span className="text-xs font-normal text-gray-500">Birth date (optional)</span>
              <input
                type="date"
                value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)}
                className="border rounded px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              入園日（任意）
              <span className="text-xs font-normal text-gray-500">
                Start date (optional) — locks attendance before this date
              </span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="border rounded px-3 py-2"
              />
            </label>
            <button
              type="submit"
              disabled={saving || !nameKanji.trim()}
              className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-2 disabled:opacity-40"
            >
              {saving ? "追加中... / Adding..." : "生徒を追加 / Add student"}
            </button>
          </form>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={bulkTwoLineMode}
                onChange={(e) => setBulkTwoLineMode(e.target.checked)}
              />
              名前が1つのセルに2行（漢字→ローマ字）で入っている「名前」列をそのまま貼り付ける
              <span className="block text-xs font-normal text-gray-500">
                Check this when pasting a "名前" column copied directly from a roster where
                each cell has kanji on one line and romaji on the next (e.g. Alt+Enter inside
                the cell)
              </span>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {bulkTwoLineMode
                ? "名前列をそのまま貼り付けてください（1人あたり2行：漢字→ローマ字）"
                : "1行に1人ずつ貼り付けてください（表計算ソフトの2列をそのまま貼り付けてもOK）"}
              <span className="text-xs font-normal text-gray-500">
                {bulkTwoLineMode
                  ? "Paste the name column as-is — 2 lines per student (kanji, then romaji)"
                  : "Paste one student per line — works with two spreadsheet columns pasted " +
                    'directly (kanji + English), or manually typed "漢字,English" (English ' +
                    "optional either way)"}
              </span>
              <textarea
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                rows={6}
                placeholder={
                  bulkTwoLineMode
                    ? "山田 太郎\nTARO YAMADA\n佐藤 花子\nHANAKO SATO"
                    : "山田 太郎, TARO YAMADA\n佐藤 花子, HANAKO SATO\n鈴木 次郎"
                }
                className="border rounded px-3 py-2 font-mono text-sm"
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              生年月日（任意・1行1人、上の名前と同じ順番で貼り付け）
              <span className="text-xs font-normal text-gray-500">
                Birth dates (optional) — one per line, same row order as the names above.
                Paste the "生年月日" column from an existing roster — it also sets the
                initial order (oldest first), so ↑↓ reordering usually isn't needed after
              </span>
              <textarea
                value={bulkBirthDatesText}
                onChange={(e) => setBulkBirthDatesText(e.target.value)}
                rows={4}
                placeholder={"2020/04/08\n2020/4/14\n2020/4/28"}
                className="border rounded px-3 py-2 font-mono text-sm"
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              入園日（任意・この一括追加分は全員同じ日付になります）
              <span className="text-xs font-normal text-gray-500">
                Start date (optional) — applies to everyone in this batch; edit a student
                individually afterward if they actually start later
              </span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="border rounded px-3 py-2"
              />
            </label>
            {birthDateCountMismatch && (
              <p className="text-xs text-red-600">
                ⚠️ 生年月日の行数（{bulkBirthDateRawLines.length}）が名前の人数（
                {bulkNames.length}）と合いません
                <span className="block">
                  Birth date line count ({bulkBirthDateRawLines.length}) doesn&apos;t match the
                  number of names ({bulkNames.length})
                </span>
              </p>
            )}
            {!birthDateCountMismatch && birthDateProblemCount > 0 && (
              <p className="text-xs text-red-600">
                ⚠️ 読み取れない生年月日が{birthDateProblemCount}件あります（下のプレビューで確認）
                <span className="block">
                  {birthDateProblemCount} birth date(s) couldn&apos;t be read — check the preview
                  below
                </span>
              </p>
            )}

            {bulkParsed.length > 0 && (
              <div className="border rounded-lg p-2 max-h-40 overflow-y-auto">
                <p className="text-xs font-semibold text-gray-500 mb-1">
                  プレビュー（この内容で登録されます）/ Preview (this is what will be added)
                </p>
                <ul className="text-xs flex flex-col divide-y">
                  {bulkParsed.map((p, i) => (
                    <li key={i} className="py-1 flex justify-between gap-2">
                      <span>{p.nameKanji}</span>
                      <span className="text-gray-400">{p.nameEnglish || "—"}</span>
                      {birthDatesProvided && (
                        <span className={p.birthDate ? "text-gray-400" : "text-red-600 font-semibold"}>
                          {p.birthDate || (p.birthDateRaw ? `⚠️ "${p.birthDateRaw}"` : "⚠️ 未入力")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-xs text-gray-500">
              {bulkParsed.length}人を追加します / {bulkParsed.length} student(s) will be added
            </p>
            <button
              type="button"
              onClick={handleAddBulk}
              disabled={saving || !canSubmitBulk}
              className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-2 disabled:opacity-40"
            >
              {saving
                ? "追加中... / Adding..."
                : `${bulkParsed.length}人を追加 / Add ${bulkParsed.length}`}
            </button>
          </div>
        )}
        {error && (
          <div className="flex flex-col items-center gap-2">
            <p className="text-red-600 text-sm text-center">
              {error === "__SESSION_EXPIRED__"
                ? "セッションの有効期限が切れました / Your session has expired"
                : error}
            </p>
            {error === "__SESSION_EXPIRED__" && (
              <button
                onClick={() => window.location.reload()}
                className="rounded-full bg-brand-600 hover:bg-brand-700 text-white px-8 py-4 text-base font-semibold"
              >
                🔄 ページを再読み込み
                <span className="block text-xs font-normal opacity-80">Reload page</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
          <h2 className="font-semibold">
            現在の生徒一覧 {!loading && `(${students.length}名)`}
            <span className="block text-xs font-normal text-gray-500">
              Current student list{!loading && ` (${students.length})`}
            </span>
          </h2>
          {students.length > 0 && (
            <div className="flex items-center gap-2">
              {reorderMode ? (
                <>
                  <button
                    type="button"
                    onClick={cancelReorder}
                    disabled={reorderSaving}
                    className="shrink-0 rounded-full border border-gray-300 text-gray-600 px-3 py-1 text-xs font-semibold disabled:opacity-40"
                  >
                    キャンセル / Cancel
                  </button>
                  <button
                    type="button"
                    onClick={saveReorder}
                    disabled={reorderSaving}
                    className="shrink-0 rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm px-3 py-1 text-xs font-semibold disabled:opacity-40"
                  >
                    {reorderSaving ? "保存中... / Saving..." : "✅ 保存 / Save"}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={startReorder}
                    className="shrink-0 rounded-full border border-blue-300 text-blue-600 px-3 py-1 text-xs font-semibold"
                  >
                    🔀 並び替え / Reorder
                  </button>
                  <button
                    type="button"
                    onClick={startBirthDateSort}
                    className="shrink-0 rounded-full border border-blue-300 text-blue-600 px-3 py-1 text-xs font-semibold"
                  >
                    🎂 生年月日順 / Sort by birth date
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {reorderMode && (
          <p className="text-xs text-blue-600 text-center mb-2">
            ▲▼ で並び替えてから「保存」を押してください
            <span className="block">Use ▲▼ to reorder, then press Save</span>
          </p>
        )}
        {loading ? (
          <SkeletonBlock />
        ) : students.length === 0 ? (
          <p className="text-gray-500 text-sm">
            まだ生徒が登録されていません / No students registered yet
          </p>
        ) : (
          <ul className="flex flex-col divide-y border rounded-xl overflow-hidden">
            {students.map((s, index) => (
              <li
                key={s.studentId}
                className="px-4 py-2.5 leading-tight flex items-center gap-3 flex-wrap"
              >
                {reorderMode && (
                  <div className="flex flex-col shrink-0">
                    <button
                      type="button"
                      onClick={() => moveLocalOrder(index, "up")}
                      disabled={index === 0 || reorderSaving}
                      className="text-blue-500 hover:text-blue-700 disabled:opacity-20 leading-none text-xs px-1"
                      aria-label="上へ移動 / Move up"
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      onClick={() => moveLocalOrder(index, "down")}
                      disabled={index === students.length - 1 || reorderSaving}
                      className="text-blue-500 hover:text-blue-700 disabled:opacity-20 leading-none text-xs px-1"
                      aria-label="下へ移動 / Move down"
                    >
                      ▼
                    </button>
                  </div>
                )}
                <div className="min-w-0 flex-1 basis-48">
                  <span className="font-medium block">{s.nameKanji}</span>
                  {s.nameEnglish && (
                    <span className="text-xs text-gray-500 block">{s.nameEnglish}</span>
                  )}
                  {s.nameHiragana && (
                    <span className="text-xs text-gray-400 block">{s.nameHiragana}</span>
                  )}
                  {s.birthDate && (
                    <span className="text-[10px] text-gray-400 block">🎂 {s.birthDate}</span>
                  )}
                  {s.startDate && (
                    <span className="text-[10px] text-gray-400 block">🏫 {s.startDate}</span>
                  )}
                  {s.endDate && (
                    <span className="text-[10px] text-red-400 block">🚪 {s.endDate}</span>
                  )}
                  {locationsByStudent[s.studentId] && (
                    <p className="text-[10px] text-green-700 truncate max-w-xs">
                      📍 {locationsByStudent[s.studentId].address}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => openAddressModal(s)}
                    disabled={reorderMode}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border disabled:opacity-40 ${
                      locationsByStudent[s.studentId]
                        ? "bg-green-50 text-green-700 border-green-300"
                        : "bg-white text-gray-500 border-gray-300"
                    }`}
                  >
                    {locationsByStudent[s.studentId] ? "🏠 住所 ✓" : "🏠 住所"}
                  </button>
                  <button
                    onClick={() => openEditName(s)}
                    disabled={reorderMode}
                    className="text-xs text-gray-400 hover:text-blue-500 underline disabled:opacity-40"
                  >
                    ✏️ 編集
                  </button>
                  <button
                    onClick={() => openMoveClass(s)}
                    disabled={reorderMode}
                    className="text-xs text-gray-400 hover:text-blue-500 underline disabled:opacity-40"
                  >
                    🔀 クラス変更
                  </button>
                  <button
                    onClick={() => handleWithdraw(s)}
                    disabled={reorderMode || withdrawingId === s.studentId}
                    className="text-xs text-gray-400 hover:text-red-500 underline disabled:opacity-40"
                  >
                    削除する / Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <button
            type="button"
            onClick={toggleShowInactive}
            className="text-xs text-gray-400 underline"
          >
            {showInactive ? "非表示の生徒を隠す" : "削除した生徒を表示"} / {showInactive ? "Hide" : "Show"} removed students
          </button>
          {showInactive && inactiveStudents.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setPurgeError(null);
                setPurgeStage("idle");
                setShowPurgeModal1(true);
              }}
              className="shrink-0 rounded-full border border-red-300 text-red-600 px-3 py-1 text-xs font-semibold"
            >
              🗑️ 全員完全に削除 / Delete all permanently
            </button>
          )}
        </div>
        {showInactive && (
          <div className="mt-2">
            {loadingInactive ? (
              <p className="text-gray-400 text-xs">読み込み中... / Loading...</p>
            ) : inactiveStudents.length === 0 ? (
              <p className="text-gray-400 text-xs">
                削除した生徒はいません / No removed students
              </p>
            ) : (
              <ul className="flex flex-col divide-y border rounded-xl overflow-hidden">
                {inactiveStudents.map((s) => (
                  <li
                    key={s.studentId}
                    className="px-4 py-1.5 leading-tight flex items-center justify-between gap-2 bg-gray-50 text-gray-500"
                  >
                    <div>
                      <span className="font-medium block">{s.nameKanji}</span>
                      {s.nameEnglish && (
                        <span className="text-xs block">{s.nameEnglish}</span>
                      )}
                      {s.nameHiragana && (
                        <span className="text-xs block">{s.nameHiragana}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        onClick={() => handleRestore(s)}
                        disabled={restoringId === s.studentId}
                        className="text-xs text-blue-500 underline disabled:opacity-40"
                      >
                        復帰させる / Restore
                      </button>
                      <button
                        onClick={() => handleDeleteInactivePermanently(s)}
                        disabled={deletingInactiveId === s.studentId}
                        className="text-xs text-red-500 underline disabled:opacity-40"
                      >
                        完全に削除 / Delete permanently
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="border border-blue-300 rounded-xl p-4 flex flex-col gap-2 bg-blue-50/40">
        <h2 className="font-semibold text-blue-700">
          バックアップのみ
          <span className="block text-xs font-normal text-blue-500">
            Back up all (no deletion)
          </span>
        </h2>
        <p className="text-xs text-gray-500">
          このクラスの生徒名簿・出席記録{hasBranchGrade && "・専門コーチの記録"}
          をExcelファイルとしてダウンロードします。何も削除しません
          <span className="block">
            Downloads roster, attendance{hasBranchGrade && ", and Coach Schedule/Headcount"}{" "}
            records as an Excel file — nothing is deleted
          </span>
        </p>
        <button
          type="button"
          onClick={handleBackupAll}
          disabled={backupAllStage === "downloading"}
          className="self-start rounded-full bg-blue-600 text-white px-4 py-2 text-sm font-semibold disabled:opacity-40"
        >
          {backupAllStage === "downloading"
            ? "ダウンロード中... / Downloading..."
            : "📥 バックアップ / Back up all"}
        </button>
        {backupAllStage === "done" && (
          <p className="text-xs text-green-700">
            ✅ ダウンロードフォルダに保存しました / Saved to your downloads folder
          </p>
        )}
        {backupAllStage === "error" && backupAllError && (
          <p className="text-xs text-red-600">{backupAllError}</p>
        )}
      </div>

      <div className="border-2 border-red-300 rounded-xl p-4 flex flex-col gap-2 bg-red-50/40">
        <h2 className="font-semibold text-red-700">
          学期末リセット
          <span className="block text-xs font-normal text-red-500">End-of-term reset</span>
        </h2>
        <p className="text-xs text-gray-500">
          バックアップを保存してから、このクラスの生徒{hasBranchGrade && "と専門コーチの記録"}
          をまとめてリセットします
          <span className="block">
            Backs up this class, then clears its roster
            {hasBranchGrade && " and Coach Schedule/Headcount records"}
          </span>
        </p>
        <button
          type="button"
          onClick={() => {
            setResetStage("idle");
            setResetError(null);
            setResetResult(null);
            setShowResetModal1(true);
          }}
          className="self-start rounded-full bg-red-600 text-white px-4 py-2 text-sm font-semibold"
        >
          🔄 リセット / Reset
        </button>

        {hasBranchGrade && (
          <div className="border-t border-red-200 pt-3 mt-1 flex flex-col gap-2">
            <h3 className="font-semibold text-red-700 text-sm">
              専門コーチ記録のみ削除
              <span className="block text-xs font-normal text-red-500">
                Coach records only (roster untouched)
              </span>
            </h3>
            <p className="text-xs text-gray-500">
              バックアップを保存してから、このクラスのコーチスケジュール・コーチ人数の記録だけを削除します。生徒名簿はそのまま残ります
              <span className="block">
                Backs up, then clears only Coach Schedule/Headcount records — the student roster
                is left untouched (e.g. students are moving to another class, not withdrawing)
              </span>
            </p>
            <button
              type="button"
              onClick={() => {
                setCoachResetStage("idle");
                setCoachResetError(null);
                setCoachResetResult(null);
                setShowCoachResetModal1(true);
              }}
              className="self-start rounded-full border border-red-400 text-red-600 px-4 py-2 text-sm font-semibold"
            >
              🗑 コーチ記録のみ削除 / Delete coach records only
            </button>
          </div>
        )}
      </div>

      {/* Reset step 1/2 — explains exactly what will happen before asking for final confirmation. */}
      {showResetModal1 && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => setShowResetModal1(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm max-h-[85vh] overflow-y-auto flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-lg font-bold text-center text-red-600">
              学期末リセットの確認（1/2）
              <span className="block text-sm font-normal text-gray-500">
                Confirm reset (1/2)
              </span>
            </h2>

            <div className="bg-gray-50 rounded-xl p-4 flex flex-col gap-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">対象クラス / Class</span>
                <span className="font-semibold">{selectedClass}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">対象人数 / Students</span>
                <span className="font-semibold">
                  {students.length}名 / {students.length}
                </span>
              </div>
            </div>

            <ul className="text-xs text-gray-600 list-disc pl-4 flex flex-col gap-2">
              <li>
                まずこのクラスの記録をバックアップとしてダウンロードします（生徒名簿・出席記録
                {hasBranchGrade && "・コーチスケジュール・コーチ人数"}）
                <span className="block text-gray-400">
                  First, downloads a backup (roster, attendance
                  {hasBranchGrade && ", Coach Schedule, Coach Headcount"})
                </span>
              </li>
              <li>
                生徒{students.length}名を一覧から削除します（後で「削除した生徒を表示」から復帰できます）
                <span className="block text-gray-400">
                  Removes all {students.length} students (recoverable later via &quot;show
                  removed students&quot;)
                </span>
              </li>
              {hasBranchGrade && (
                <>
                  <li className="text-red-600 font-semibold">
                    このクラスのコーチスケジュール・コーチ人数の記録は完全に削除され、復元できません
                    <span className="block text-red-400 font-normal">
                      This class&apos;s Coach Schedule/Headcount records are permanently deleted —
                      cannot be undone
                    </span>
                  </li>
                  <li>
                    専門コーチの種目リスト自体は削除しません（他の学年でも使うため）
                    <span className="block text-gray-400">
                      The Coach category list itself is kept (other grades still use it)
                    </span>
                  </li>
                </>
              )}
            </ul>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setShowResetModal1(false)}
                className="rounded-full border border-gray-300 py-3 font-semibold"
              >
                キャンセル / Cancel
              </button>
              <button
                onClick={() => {
                  setShowResetModal1(false);
                  setShowResetModal2(true);
                }}
                className="rounded-full bg-red-600 text-white py-3 font-semibold"
              >
                次へ / Next
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset step 2/2 — final confirmation, then shows live progress and the result. */}
      {showResetModal2 && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => resetStage === "idle" && setShowResetModal2(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            {resetStage === "done" ? (
              <>
                <h2 className="text-lg font-bold text-center text-green-700">
                  完了しました
                  <span className="block text-sm font-normal text-gray-500">Done</span>
                </h2>
                <div className="bg-gray-50 rounded-xl p-4 flex flex-col gap-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-500">削除した生徒 / Students removed</span>
                    <span className="font-semibold">{resetResult?.studentsRemoved}名</span>
                  </div>
                  {hasBranchGrade && (
                    <>
                      <div className="flex justify-between">
                        <span className="text-gray-500">
                          削除したスケジュール記録 / Schedule rows deleted
                        </span>
                        <span className="font-semibold">{resetResult?.scheduleRowsDeleted}件</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">
                          削除した人数記録 / Headcount rows deleted
                        </span>
                        <span className="font-semibold">{resetResult?.headcountRowsDeleted}件</span>
                      </div>
                    </>
                  )}
                </div>
                <p className="text-xs text-gray-400 text-center">
                  バックアップファイルはダウンロードフォルダに保存されました
                  <span className="block">
                    The backup file was saved to your downloads folder
                  </span>
                </p>
                <button
                  onClick={() => setShowResetModal2(false)}
                  className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-3 font-semibold"
                >
                  閉じる / Close
                </button>
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold text-center text-red-600">
                  学期末リセットの確認（2/2）
                  <span className="block text-sm font-normal text-gray-500">
                    Confirm reset (2/2)
                  </span>
                </h2>

                <div className="bg-red-50 border border-red-300 rounded-xl p-4">
                  <p className="text-sm text-red-800 font-semibold text-center">
                    {hasBranchGrade ? (
                      <>
                        ⚠ まずバックアップを保存します。保存が終わり次第、このクラスのコーチスケジュール・コーチ人数の記録は完全に削除され、二度と元に戻せません
                        <span className="block text-xs font-normal mt-1">
                          We&apos;ll back up the data first. Once that&apos;s done, this
                          class&apos;s Coach Schedule/Headcount records are permanently deleted —
                          there is no undo.
                        </span>
                      </>
                    ) : (
                      <>
                        まずバックアップを保存してから、生徒{students.length}
                        名を一覧から削除します（後で復帰できます）
                        <span className="block text-xs font-normal mt-1">
                          We&apos;ll back up the data first, then remove all {students.length}{" "}
                          students from the roster (recoverable later).
                        </span>
                      </>
                    )}
                  </p>
                </div>

                {resetStage === "backing-up" && (
                  <p className="text-sm text-center text-gray-600">
                    📥 バックアップを保存中... / Saving backup...
                  </p>
                )}
                {resetStage === "deleting" && (
                  <p className="text-sm text-center text-gray-600">
                    🗑 削除中... / Deleting...
                  </p>
                )}
                {resetStage === "error" && resetError && (
                  <p className="text-red-600 text-sm text-center">{resetError}</p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setShowResetModal2(false)}
                    disabled={resetStage === "backing-up" || resetStage === "deleting"}
                    className="rounded-full border border-gray-300 py-3 font-semibold disabled:opacity-40"
                  >
                    キャンセル / Cancel
                  </button>
                  <button
                    onClick={handleReset}
                    disabled={resetStage === "backing-up" || resetStage === "deleting"}
                    className="rounded-full bg-red-600 text-white py-3 font-semibold disabled:opacity-40"
                  >
                    {resetStage === "backing-up" || resetStage === "deleting"
                      ? "処理中... / Processing..."
                      : "リセットする / Reset"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 削除した生徒を完全に削除 (bulk), step 1/2 */}
      {showPurgeModal1 && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => setShowPurgeModal1(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm max-h-[85vh] overflow-y-auto flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-lg font-bold text-center text-red-600">
              完全削除の確認（1/2）
              <span className="block text-sm font-normal text-gray-500">
                Confirm permanent delete (1/2)
              </span>
            </h2>

            <div className="bg-gray-50 rounded-xl p-4 flex flex-col gap-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">対象クラス / Class</span>
                <span className="font-semibold">{selectedClass}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">対象人数 / Students</span>
                <span className="font-semibold">
                  {inactiveStudents.length}名 / {inactiveStudents.length}
                </span>
              </div>
            </div>

            <ul className="text-xs text-gray-600 list-disc pl-4 flex flex-col gap-2">
              <li className="text-red-600 font-semibold">
                「削除した生徒を表示」に出ているこのクラスの{inactiveStudents.length}
                名が完全に削除され、二度と復元できません
                <span className="block text-red-400 font-normal">
                  All {inactiveStudents.length} students currently shown in this class&apos;s
                  removed list are permanently deleted — there is no undo
                </span>
              </li>
              <li className="text-green-700 font-semibold">
                出席記録など過去のデータ自体は削除しません（この生徒の名前が今後見つからなくなるだけです）
                <span className="block text-green-600 font-normal">
                  Past attendance etc. is not deleted — only this student&apos;s name stops being
                  findable going forward
                </span>
              </li>
              <li>
                コピーを残したい場合は、先に「📥 バックアップ」ボタンでダウンロードしておいてください
                <span className="block text-gray-400">
                  If you want a copy, download one with the "📥 Back up all" button first
                </span>
              </li>
            </ul>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setShowPurgeModal1(false)}
                className="rounded-full border border-gray-300 py-3 font-semibold"
              >
                キャンセル / Cancel
              </button>
              <button
                onClick={() => {
                  setShowPurgeModal1(false);
                  setShowPurgeModal2(true);
                }}
                className="rounded-full bg-red-600 text-white py-3 font-semibold"
              >
                次へ / Next
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 削除した生徒を完全に削除 (bulk), step 2/2 */}
      {showPurgeModal2 && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => purgeStage === "idle" && setShowPurgeModal2(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            {purgeStage === "done" ? (
              <>
                <h2 className="text-lg font-bold text-center text-green-700">
                  完了しました
                  <span className="block text-sm font-normal text-gray-500">Done</span>
                </h2>
                <p className="text-sm text-center">
                  {purgeResult?.length ?? 0}名を完全に削除しました
                  <span className="block text-xs text-gray-500">
                    {purgeResult?.length ?? 0} student(s) permanently deleted
                  </span>
                </p>
                <button
                  onClick={() => setShowPurgeModal2(false)}
                  className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-3 font-semibold"
                >
                  閉じる / Close
                </button>
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold text-center text-red-600">
                  完全削除の確認（2/2）
                  <span className="block text-sm font-normal text-gray-500">
                    Confirm permanent delete (2/2)
                  </span>
                </h2>

                <div className="bg-red-50 border border-red-300 rounded-xl p-4">
                  <p className="text-sm text-red-800 font-semibold text-center">
                    ⚠ 本当によろしいですか？この{inactiveStudents.length}
                    名は完全に削除され、二度と元に戻せません
                    <span className="block text-xs font-normal mt-1">
                      Are you sure? These {inactiveStudents.length} students will be permanently
                      deleted — there is no undo.
                    </span>
                  </p>
                </div>

                {purgeStage === "deleting" && (
                  <p className="text-sm text-center text-gray-600">🗑 削除中... / Deleting...</p>
                )}
                {purgeStage === "error" && purgeError && (
                  <p className="text-red-600 text-sm text-center">{purgeError}</p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setShowPurgeModal2(false)}
                    disabled={purgeStage === "deleting"}
                    className="rounded-full border border-gray-300 py-3 font-semibold disabled:opacity-40"
                  >
                    キャンセル / Cancel
                  </button>
                  <button
                    onClick={handlePurgeAllInactive}
                    disabled={purgeStage === "deleting"}
                    className="rounded-full bg-red-600 text-white py-3 font-semibold disabled:opacity-40"
                  >
                    {purgeStage === "deleting" ? "削除中... / Deleting..." : "削除する / Delete"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Coach-records-only reset, step 1/2 */}
      {showCoachResetModal1 && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => setShowCoachResetModal1(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm max-h-[85vh] overflow-y-auto flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-lg font-bold text-center text-red-600">
              専門コーチ記録削除の確認（1/2）
              <span className="block text-sm font-normal text-gray-500">
                Confirm coach-records delete (1/2)
              </span>
            </h2>

            <div className="bg-gray-50 rounded-xl p-4 flex flex-col gap-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">対象クラス / Class</span>
                <span className="font-semibold">{selectedClass}</span>
              </div>
            </div>

            <ul className="text-xs text-gray-600 list-disc pl-4 flex flex-col gap-2">
              <li>
                まずこのクラスの記録をバックアップとしてダウンロードします（生徒名簿・出席記録・コーチスケジュール・コーチ人数）
                <span className="block text-gray-400">
                  First, downloads a backup (roster, attendance, Coach Schedule, Coach Headcount)
                </span>
              </li>
              <li className="text-green-700 font-semibold">
                生徒名簿・出席記録は削除しません
                <span className="block text-green-600 font-normal">
                  The student roster and attendance history are NOT touched
                </span>
              </li>
              <li className="text-red-600 font-semibold">
                このクラスのコーチスケジュール・コーチ人数の記録は完全に削除され、復元できません
                <span className="block text-red-400 font-normal">
                  This class&apos;s Coach Schedule/Headcount records are permanently deleted —
                  cannot be undone
                </span>
              </li>
              <li>
                専門コーチの種目リスト自体は削除しません（他の学年でも使うため）
                <span className="block text-gray-400">
                  The Coach category list itself is kept (other grades still use it)
                </span>
              </li>
            </ul>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setShowCoachResetModal1(false)}
                className="rounded-full border border-gray-300 py-3 font-semibold"
              >
                キャンセル / Cancel
              </button>
              <button
                onClick={() => {
                  setShowCoachResetModal1(false);
                  setShowCoachResetModal2(true);
                }}
                className="rounded-full bg-red-600 text-white py-3 font-semibold"
              >
                次へ / Next
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Coach-records-only reset, step 2/2 */}
      {showCoachResetModal2 && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => coachResetStage === "idle" && setShowCoachResetModal2(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            {coachResetStage === "done" ? (
              <>
                <h2 className="text-lg font-bold text-center text-green-700">
                  完了しました
                  <span className="block text-sm font-normal text-gray-500">Done</span>
                </h2>
                <div className="bg-gray-50 rounded-xl p-4 flex flex-col gap-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-500">
                      削除したスケジュール記録 / Schedule rows deleted
                    </span>
                    <span className="font-semibold">{coachResetResult?.scheduleRowsDeleted}件</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">
                      削除した人数記録 / Headcount rows deleted
                    </span>
                    <span className="font-semibold">{coachResetResult?.headcountRowsDeleted}件</span>
                  </div>
                </div>
                <p className="text-xs text-gray-400 text-center">
                  バックアップファイルはダウンロードフォルダに保存されました。生徒名簿は変更されていません
                  <span className="block">
                    The backup file was saved to your downloads folder. The student roster is
                    unchanged.
                  </span>
                </p>
                <button
                  onClick={() => setShowCoachResetModal2(false)}
                  className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-3 font-semibold"
                >
                  閉じる / Close
                </button>
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold text-center text-red-600">
                  専門コーチ記録削除の確認（2/2）
                  <span className="block text-sm font-normal text-gray-500">
                    Confirm coach-records delete (2/2)
                  </span>
                </h2>

                <div className="bg-red-50 border border-red-300 rounded-xl p-4">
                  <p className="text-sm text-red-800 font-semibold text-center">
                    ⚠ まずバックアップを保存します。保存が終わり次第、このクラスのコーチスケジュール・コーチ人数の記録は完全に削除され、二度と元に戻せません（生徒名簿は削除されません）
                    <span className="block text-xs font-normal mt-1">
                      We&apos;ll back up the data first. Once that&apos;s done, this class&apos;s
                      Coach Schedule/Headcount records are permanently deleted — there is no undo.
                      (The student roster is not deleted.)
                    </span>
                  </p>
                </div>

                {coachResetStage === "backing-up" && (
                  <p className="text-sm text-center text-gray-600">
                    📥 バックアップを保存中... / Saving backup...
                  </p>
                )}
                {coachResetStage === "deleting" && (
                  <p className="text-sm text-center text-gray-600">
                    🗑 削除中... / Deleting...
                  </p>
                )}
                {coachResetStage === "error" && coachResetError && (
                  <p className="text-red-600 text-sm text-center">{coachResetError}</p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setShowCoachResetModal2(false)}
                    disabled={coachResetStage === "backing-up" || coachResetStage === "deleting"}
                    className="rounded-full border border-gray-300 py-3 font-semibold disabled:opacity-40"
                  >
                    キャンセル / Cancel
                  </button>
                  <button
                    onClick={handleCoachReset}
                    disabled={coachResetStage === "backing-up" || coachResetStage === "deleting"}
                    className="rounded-full bg-red-600 text-white py-3 font-semibold disabled:opacity-40"
                  >
                    {coachResetStage === "backing-up" || coachResetStage === "deleting"
                      ? "処理中... / Processing..."
                      : "削除する / Delete"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {addressModal && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !addressSaving && setAddressModal(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm sm:max-w-2xl max-h-[90vh] overflow-y-auto flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-bold text-lg text-center">
              {addressModal.nameKanji}
              <span className="block text-sm font-normal text-gray-500">
                送迎バス用の住所 / Home address for bus routing
              </span>
            </h2>

            {addressLoading ? (
              <p className="text-gray-400 text-sm text-center">読み込み中... / Loading...</p>
            ) : (
              <div className="flex flex-col sm:grid sm:grid-cols-2 sm:gap-6 gap-3">
                <div className="flex flex-col gap-3">
                  <label className="flex flex-col gap-1 text-sm">
                    住所（できればGoogle Mapsのリンク／GPS座標）
                    <span className="text-xs font-normal text-gray-500">
                      For best accuracy, use a Google Maps "Copy link" or right-click coordinates
                      instead of typing a plain address — free-text search often can't pinpoint
                      the exact building in Thailand
                    </span>
                    <textarea
                      value={addressModal.input}
                      onChange={(e) => {
                        setAddressModal({ ...addressModal, input: e.target.value });
                        setPendingResult(null);
                      }}
                      placeholder="例：123 ถนนสุขุมวิท กรุงเทพฯ　または　13.7563, 100.5018"
                      rows={3}
                      autoFocus
                      className="border border-gray-300 rounded-lg px-3 py-2 resize-none"
                    />
                  </label>

                  <button
                    onClick={lookupAddress}
                    disabled={addressLookingUp || !addressModal.input.trim()}
                    className="rounded-full bg-blue-50 border border-blue-300 text-blue-700 py-2.5 font-semibold disabled:opacity-40"
                  >
                    {addressLookingUp ? "検索中... / Searching..." : "🔍 検索 / Look up"}
                  </button>

                  {pendingResult && (
                    <div className="bg-green-50 border border-green-300 rounded-lg p-3 text-xs text-green-800">
                      見つかりました（まだ保存されていません）
                      <span className="block">Found — not saved yet, press 保存 below</span>
                      <span className="block font-medium mt-0.5">{pendingResult.displayName}</span>
                    </div>
                  )}
                  {addressError && (
                    <p className="text-red-600 text-sm text-center">{addressError}</p>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setAddressModal(null)}
                      disabled={addressSaving}
                      className="rounded-full bg-gray-100 text-gray-600 py-2.5 font-semibold disabled:opacity-40"
                    >
                      閉じる / Close
                    </button>
                    <button
                      onClick={confirmSaveAddress}
                      disabled={addressSaving || !pendingResult}
                      className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-2.5 font-semibold disabled:opacity-40"
                    >
                      {addressSaving ? "保存中... / Saving..." : "💾 保存 / Save"}
                    </button>
                  </div>

                  {savedLocation &&
                    (addressConfirmRemove ? (
                      <div className="flex flex-col gap-2 items-center">
                        <p className="text-xs text-red-600 font-semibold">
                          登録済みの住所を削除しますか？ / Remove the saved address?
                        </p>
                        <div className="grid grid-cols-2 gap-2 w-full">
                          <button
                            onClick={() => setAddressConfirmRemove(false)}
                            disabled={addressSaving}
                            className="rounded-full bg-gray-100 text-gray-600 py-2 text-sm font-semibold disabled:opacity-40"
                          >
                            キャンセル / Cancel
                          </button>
                          <button
                            onClick={removeAddress}
                            disabled={addressSaving}
                            className="rounded-full bg-red-600 text-white py-2 text-sm font-semibold disabled:opacity-40"
                          >
                            削除する / Remove
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={() => setAddressConfirmRemove(true)}
                        className="text-xs text-red-500 underline text-center"
                    >
                      登録済みの住所を削除 / Remove saved address
                    </button>
                  ))}
                </div>

                <div className="flex flex-col gap-2">
                  <p className="text-xs font-semibold text-gray-500">
                    {pendingResult
                      ? "地図で確認（まだ保存されていません） / Confirm on the map (not saved yet)"
                      : "地図で確認 / Confirm on the map"}
                  </p>
                  {pendingResult || savedLocation ? (
                    <>
                      <iframe
                        key={`${(pendingResult ?? savedLocation)!.lat},${(pendingResult ?? savedLocation)!.lng}`}
                        title="住所の地図 / Address map"
                        src={osmEmbedUrl(
                          (pendingResult ?? savedLocation)!.lat,
                          (pendingResult ?? savedLocation)!.lng
                        )}
                        className={`w-full h-64 sm:h-full min-h-64 rounded-lg border ${
                          pendingResult ? "border-2 border-green-400" : "border-gray-300"
                        }`}
                      />
                      <a
                        href={`https://www.google.com/maps?q=${(pendingResult ?? savedLocation)!.lat},${(pendingResult ?? savedLocation)!.lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-blue-600 underline text-center"
                      >
                        Google Mapsで開く / Open in Google Maps
                      </a>
                    </>
                  ) : (
                    <div className="w-full h-64 sm:h-full min-h-64 rounded-lg border border-dashed border-gray-300 flex items-center justify-center text-center px-4">
                      <p className="text-xs text-gray-400">
                        検索するとここに地図が表示されます
                        <span className="block">The map appears here once you look up an address</span>
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {editNameModal && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !editNameSaving && setEditNameModal(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm max-h-[85vh] overflow-y-auto flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-bold text-lg text-center">
              生徒情報を修正
              <span className="block text-sm font-normal text-gray-500">Edit student info</span>
            </h2>
            <label className="flex flex-col gap-1 text-sm">
              名前（漢字）
              <span className="text-xs font-normal text-gray-500">Name (Kanji)</span>
              <input
                type="text"
                value={editNameModal.nameKanji}
                onChange={(e) =>
                  setEditNameModal({ ...editNameModal, nameKanji: e.target.value })
                }
                autoFocus
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              英語名（任意）
              <span className="text-xs font-normal text-gray-500">English name (optional)</span>
              <input
                type="text"
                value={editNameModal.nameEnglish}
                onChange={(e) =>
                  setEditNameModal({ ...editNameModal, nameEnglish: e.target.value })
                }
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              ひらがな名（自動入力・修正可）
              <span className="text-xs font-normal text-gray-500">
                Hiragana name (auto-filled from Romaji, fix if wrong)
              </span>
              <input
                type="text"
                value={editNameModal.nameHiragana}
                onChange={(e) =>
                  setEditNameModal({ ...editNameModal, nameHiragana: e.target.value })
                }
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              生年月日（任意）
              <span className="text-xs font-normal text-gray-500">Birth date (optional)</span>
              <input
                type="date"
                value={editNameModal.birthDate}
                onChange={(e) =>
                  setEditNameModal({ ...editNameModal, birthDate: e.target.value })
                }
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              入園日（任意）
              <span className="text-xs font-normal text-gray-500">
                Start date (optional) — locks attendance before this date
              </span>
              <input
                type="date"
                value={editNameModal.startDate}
                onChange={(e) =>
                  setEditNameModal({ ...editNameModal, startDate: e.target.value })
                }
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              退園日（任意・中途退園した場合のみ）
              <span className="text-xs font-normal text-gray-500">
                End date (optional, mid-term withdrawal) — locks attendance
                after this date
              </span>
              <input
                type="date"
                value={editNameModal.endDate}
                onChange={(e) =>
                  setEditNameModal({ ...editNameModal, endDate: e.target.value })
                }
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <p className="text-[10px] text-gray-400 text-center">
              保存すると出席簿・出席確認・送迎管理など全ページの表示に反映されます
              <span className="block">
                Takes effect on the Dashboard, check-in, pickup, and everywhere else this
                student's name is shown
              </span>
            </p>
            {editNameError && (
              <p className="text-red-600 text-sm text-center">{editNameError}</p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setEditNameModal(null)}
                disabled={editNameSaving}
                className="rounded-full bg-gray-100 text-gray-600 py-2.5 font-semibold disabled:opacity-40"
              >
                キャンセル / Cancel
              </button>
              <button
                onClick={saveEditName}
                disabled={editNameSaving || !editNameModal.nameKanji.trim()}
                className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-2.5 font-semibold disabled:opacity-40"
              >
                {editNameSaving ? "保存中... / Saving..." : "保存 / Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {moveClassModal && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !moveClassSaving && setMoveClassModal(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-bold text-lg text-center">
              {moveClassModal.nameKanji}
              <span className="block text-sm font-normal text-gray-500">
                クラス変更 / Move to a different class
              </span>
            </h2>
            <label className="flex flex-col gap-1 text-sm">
              移動先クラス
              <span className="text-xs font-normal text-gray-500">Destination class</span>
              <Select
                value={moveClassModal.targetClass}
                onChange={(v) => setMoveClassModal({ ...moveClassModal, targetClass: v })}
                options={allClassNames
                  .filter((c) => c !== selectedClass)
                  .map((c) => ({ value: c, label: c }))}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white flex items-center justify-between gap-2"
              />
            </label>
            <p className="text-[10px] text-gray-400 text-center">
              過去の出席記録はそのまま{selectedClass}に残ります。移動後の記録から新しいクラスになります
              <span className="block">
                Past attendance history stays under {selectedClass}; records from after the move
                will be under the new class
              </span>
            </p>
            {moveClassError && (
              <p className="text-red-600 text-sm text-center">{moveClassError}</p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setMoveClassModal(null)}
                disabled={moveClassSaving}
                className="rounded-full bg-gray-100 text-gray-600 py-2.5 font-semibold disabled:opacity-40"
              >
                キャンセル / Cancel
              </button>
              <button
                onClick={saveMoveClass}
                disabled={moveClassSaving || !moveClassModal.targetClass}
                className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-2.5 font-semibold disabled:opacity-40"
              >
                {moveClassSaving ? "移動中... / Moving..." : "移動する / Move"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
