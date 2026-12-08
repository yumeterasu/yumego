"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CLASSES, classNameToEnglish } from "@/lib/classes";
import { useExtraClasses } from "@/hooks/useExtraClasses";
import { apiFetch, SessionExpiredError } from "@/lib/apiFetch";
import type { ExtraClass, Teacher } from "@/lib/sheets";
import {
  CLASS_COLOR_OPTIONS,
  CLASS_COLOR_SWATCH_STYLES,
} from "@/lib/classColors";
import Select from "@/components/Select";
import { SkeletonBlock } from "@/components/Skeleton";

const UNSET_TEACHER = "__unset__";

type Branch = "プロンポン" | "トンロー";
type ClassKind = "roster" | "headcount";
type Editing = {
  id: string | null;
  branch: Branch;
  suffix: string;
  nameEn: string;
  kind: ClassKind;
};

export default function ClassManagementPage() {
  const { enNames: extraClassEnNames } = useExtraClasses();

  const [classes, setClasses] = useState<ExtraClass[]>([]);
  const [colors, setColors] = useState<Record<string, string>>({});
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [classTeacherIds, setClassTeacherIds] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingColorFor, setSavingColorFor] = useState<string | null>(null);
  const [savingTeacherFor, setSavingTeacherFor] = useState<string | null>(null);

  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);

  const [confirmDeactivateId, setConfirmDeactivateId] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);

  const [deleteModal, setDeleteModal] = useState<ExtraClass | null>(null);
  const [deleteFinalStep, setDeleteFinalStep] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [classesRes, colorsRes, teachersRes, classTeachersRes] = await Promise.all([
        apiFetch("/api/extra-classes"),
        apiFetch("/api/class-colors"),
        apiFetch("/api/teachers"),
        apiFetch("/api/class-teacher"),
      ]);
      if (!classesRes.ok) throw new Error("failed");
      const classesData = await classesRes.json();
      setClasses(classesData.classes ?? []);

      const colorMap: Record<string, string> = {};
      if (colorsRes.ok) {
        const colorsData = await colorsRes.json();
        for (const c of colorsData.colors ?? []) colorMap[c.className] = c.color;
      }
      setColors(colorMap);

      if (teachersRes.ok) {
        const teachersData = await teachersRes.json();
        setTeachers(teachersData.teachers ?? []);
      }
      const teacherIdMap: Record<string, string> = {};
      if (classTeachersRes.ok) {
        const classTeachersData = await classTeachersRes.json();
        for (const a of classTeachersData.assignments ?? []) teacherIdMap[a.className] = a.teacherId;
      }
      setClassTeacherIds(teacherIdMap);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setError("__SESSION_EXPIRED__");
      } else {
        setError("データの取得に失敗しました / Failed to load data");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function pickColor(className: string, color: string | null) {
    // Picking the already-set color again resets it to default.
    const nextColor = colors[className] === color ? null : color;
    setSavingColorFor(className);
    setError(null);
    try {
      const res = await fetch("/api/class-colors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ className, color: nextColor }),
      });
      if (!res.ok) throw new Error("failed");
      setColors((prev) => {
        const next = { ...prev };
        if (nextColor === null) delete next[className];
        else next[className] = nextColor;
        return next;
      });
    } catch {
      setError("保存に失敗しました / Failed to save");
    } finally {
      setSavingColorFor(null);
    }
  }

  async function pickTeacher(className: string, teacherId: string | null) {
    setSavingTeacherFor(className);
    setError(null);
    try {
      const res = await fetch("/api/class-teacher", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ className, teacherId }),
      });
      if (!res.ok) throw new Error("failed");
      setClassTeacherIds((prev) => {
        const next = { ...prev };
        if (teacherId === null) delete next[className];
        else next[className] = teacherId;
        return next;
      });
    } catch {
      setError("保存に失敗しました / Failed to save");
    } finally {
      setSavingTeacherFor(null);
    }
  }

  // 担当の先生 -- 先生登録（管理メニュー）のリストから選ぶ。選んだ名前は
  // トップページの各クラスボタンにそのまま表示される（select-class/
  // page.tsx の useClassTeachers 参照）。
  function TeacherPicker({ className }: { className: string }) {
    const currentId = classTeacherIds[className] ?? "";
    return (
      <Select
        value={currentId || UNSET_TEACHER}
        onChange={(v) => pickTeacher(className, v === UNSET_TEACHER ? null : v)}
        disabled={savingTeacherFor === className}
        options={[
          { value: UNSET_TEACHER, label: "未設定 / Unset" },
          ...teachers.map((t) => ({ value: t.id, label: t.name })),
        ]}
        className="w-full max-w-[220px] border border-gray-300 rounded-lg px-3 py-1.5 text-sm bg-white flex items-center justify-between gap-2 disabled:opacity-40"
      />
    );
  }

  function ColorSwatches({ className }: { className: string }) {
    const colorKey = colors[className];
    return (
      <div className="flex gap-1.5 flex-wrap">
        {CLASS_COLOR_OPTIONS.map((c) => (
          <button
            key={c}
            onClick={() => pickColor(className, c)}
            disabled={savingColorFor === className}
            aria-label={c}
            className={`w-6 h-6 rounded-full ${CLASS_COLOR_SWATCH_STYLES[c]} disabled:opacity-40 ${
              colorKey === c ? "ring-2 ring-offset-2 ring-gray-700" : ""
            }`}
          />
        ))}
        <button
          onClick={() => pickColor(className, null)}
          disabled={savingColorFor === className || !colorKey}
          className="px-2.5 h-6 rounded-full border border-gray-300 text-[10px] text-gray-500 disabled:opacity-30"
        >
          リセット / None
        </button>
      </div>
    );
  }

  function openAdd() {
    setEditing({ id: null, branch: "プロンポン", suffix: "", nameEn: "", kind: "roster" });
  }
  function openEdit(c: ExtraClass) {
    setEditing({ id: c.id, branch: c.branch, suffix: c.suffix, nameEn: c.nameEn, kind: c.kind });
  }

  async function saveEditing() {
    if (!editing || !editing.suffix.trim()) return;
    setSaving(true);
    setError(null);
    try {
      if (editing.id === null) {
        const res = await fetch("/api/extra-classes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            branch: editing.branch,
            suffix: editing.suffix.trim(),
            nameEn: editing.nameEn.trim(),
            kind: editing.kind,
          }),
        });
        if (!res.ok) throw new Error("failed");
        const data = await res.json();
        setClasses((prev) => [
          ...prev,
          {
            id: data.id,
            branch: editing.branch,
            suffix: editing.suffix.trim(),
            nameEn: editing.nameEn.trim(),
            active: true,
            kind: editing.kind,
          },
        ]);
      } else {
        const res = await fetch("/api/extra-classes", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: editing.id,
            suffix: editing.suffix.trim(),
            nameEn: editing.nameEn.trim(),
          }),
        });
        if (!res.ok) throw new Error("failed");
        setClasses((prev) =>
          prev.map((c) =>
            c.id === editing.id
              ? { ...c, suffix: editing.suffix.trim(), nameEn: editing.nameEn.trim() }
              : c
          )
        );
      }
      setEditing(null);
    } catch {
      setError("保存に失敗しました / Failed to save");
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(c: ExtraClass) {
    setToggling(true);
    setError(null);
    try {
      const res = await fetch("/api/extra-classes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id, active: !c.active }),
      });
      if (!res.ok) throw new Error("failed");
      setClasses((prev) => prev.map((x) => (x.id === c.id ? { ...x, active: !x.active } : x)));
      setConfirmDeactivateId(null);
    } catch {
      setError("更新に失敗しました / Failed to update");
    } finally {
      setToggling(false);
    }
  }

  function openDeleteModal(c: ExtraClass) {
    setDeleteModal(c);
    setDeleteFinalStep(false);
    setDeleteError(null);
  }

  async function confirmDelete() {
    if (!deleteModal) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/extra-classes?id=${encodeURIComponent(deleteModal.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "failed");
      }
      setClasses((prev) => prev.filter((c) => c.id !== deleteModal.id));
      setDeleteModal(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "削除に失敗しました / Failed to delete");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <main className="min-h-screen p-4 sm:p-6 flex flex-col gap-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold page-title">クラス管理</h1>
          <p className="text-xs text-gray-400">Class Management</p>
          <p className="text-sm text-gray-500">
            追加クラスの管理と、トップページの各クラスボタンの色・担当の先生を設定します
            <span className="block text-xs">
              Manage extra classes, and set each class button's color and teacher on the top page
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <Link
            href="/dashboard/admin-menu"
            className="rounded-full bg-gray-100 text-gray-600 px-4 py-2.5 text-sm font-semibold"
          >
            ← 戻る
            <span className="block text-[10px] font-normal opacity-70">Back</span>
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

      <div className="max-w-2xl mx-auto w-full flex flex-col gap-4">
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
        <>
          <div className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-gray-500">
              固定クラス（名前変更不可、色・先生は設定可）
              <span className="block text-xs font-normal text-gray-400">
                Fixed classes — name can't change, color/teacher can
              </span>
            </h2>
            <div className="flex flex-col gap-2">
              {CLASSES.map((name) => (
                <div key={name} className="border rounded-xl p-3 flex flex-col gap-2">
                  <p className="text-sm font-semibold">
                    {name}
                    <span className="block text-[10px] font-normal text-gray-400">
                      {classNameToEnglish(name, extraClassEnNames)}
                    </span>
                  </p>
                  <ColorSwatches className={name} />
                  <TeacherPicker className={name} />
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-gray-500">
              追加クラス
              <span className="block text-xs font-normal text-gray-400">Extra classes</span>
            </h2>
            <div className="flex flex-col gap-3">
              {classes.map((c) => {
                const fullName = `${c.branch}　${c.suffix}`;
                return (
                  <div
                    key={c.id}
                    className={`border rounded-xl p-4 flex flex-col gap-3 ${
                      c.active ? "border-gray-300" : "border-gray-200 bg-gray-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className={c.active ? "" : "opacity-60"}>
                        <p className="font-semibold">{fullName}</p>
                        <p className="text-xs text-gray-400">{c.nameEn}</p>
                        <span
                          className={`inline-block mt-1 text-[10px] px-2 py-0.5 rounded-full border ${
                            c.active
                              ? "bg-green-50 text-green-700 border-green-300"
                              : "bg-gray-100 text-gray-500 border-gray-300"
                          }`}
                        >
                          {c.active ? "有効 / Active" : "無効（非表示） / Inactive"}
                        </span>
                        {c.kind === "headcount" && (
                          <span className="inline-block mt-1 ml-1 text-[10px] px-2 py-0.5 rounded-full border bg-purple-50 text-purple-700 border-purple-300">
                            人数のみ / Headcount only
                          </span>
                        )}
                      </div>
                      {confirmDeactivateId === c.id ? (
                        <div className="flex flex-col gap-1 items-end shrink-0">
                          <p className="text-xs text-red-600 font-semibold text-right">
                            トップページから
                            <br />
                            非表示にしますか？
                          </p>
                          <div className="flex gap-2">
                            <button
                              onClick={() => setConfirmDeactivateId(null)}
                              disabled={toggling}
                              className="rounded-full bg-gray-100 text-gray-600 px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
                            >
                              キャンセル
                            </button>
                            <button
                              onClick={() => toggleActive(c)}
                              disabled={toggling}
                              className="rounded-full bg-red-600 text-white px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
                            >
                              無効にする
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex gap-2 shrink-0">
                          <button
                            onClick={() => openEdit(c)}
                            className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
                            aria-label="編集 / Edit"
                          >
                            ✏️
                          </button>
                          {c.active ? (
                            <button
                              onClick={() => setConfirmDeactivateId(c.id)}
                              className="rounded-full bg-red-50 text-red-600 border border-red-300 w-9 h-9 flex items-center justify-center"
                              aria-label="無効にする / Deactivate"
                            >
                              🚫
                            </button>
                          ) : (
                            <>
                              <button
                                onClick={() => toggleActive(c)}
                                disabled={toggling}
                                className="rounded-full bg-green-50 text-green-700 border border-green-300 w-9 h-9 flex items-center justify-center disabled:opacity-40"
                                aria-label="有効にする / Activate"
                              >
                                ✅
                              </button>
                              <button
                                onClick={() => openDeleteModal(c)}
                                className="rounded-full bg-red-50 text-red-600 border border-red-300 w-9 h-9 flex items-center justify-center"
                                aria-label="完全に削除 / Delete permanently"
                              >
                                🗑
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                    <div className={`flex flex-col gap-3 ${c.active ? "" : "opacity-60"}`}>
                      <ColorSwatches className={fullName} />
                      <TeacherPicker className={fullName} />
                    </div>
                  </div>
                );
              })}

              <button
                onClick={openAdd}
                className="rounded-xl border-2 border-dashed border-gray-300 text-gray-500 py-4 font-semibold hover:bg-gray-50"
              >
                ＋ 新しいクラスを追加
                <span className="block text-xs font-normal opacity-70">Add new class</span>
              </button>
            </div>
          </div>
        </>
      )}
      </div>

      {editing && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !saving && setEditing(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-bold text-lg text-center">
              {editing.id === null ? "新しいクラスを追加" : "クラスを編集"}
              <span className="block text-sm font-normal text-gray-500">
                {editing.id === null ? "Add new class" : "Edit class"}
              </span>
            </h2>
            <div className="flex flex-col gap-1 text-sm">
              校舎
              <span className="text-xs font-normal text-gray-500">Branch</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={editing.id !== null}
                  onClick={() => setEditing({ ...editing, branch: "プロンポン" })}
                  className={`rounded-full border py-2 text-sm font-semibold disabled:opacity-50 ${
                    editing.branch === "プロンポン"
                      ? "bg-blue-50 border-blue-400 text-blue-700 ring-2 ring-blue-500"
                      : "bg-white border-gray-300 text-gray-500"
                  }`}
                >
                  プロンポン
                </button>
                <button
                  type="button"
                  disabled={editing.id !== null}
                  onClick={() => setEditing({ ...editing, branch: "トンロー" })}
                  className={`rounded-full border py-2 text-sm font-semibold disabled:opacity-50 ${
                    editing.branch === "トンロー"
                      ? "bg-blue-50 border-blue-400 text-blue-700 ring-2 ring-blue-500"
                      : "bg-white border-gray-300 text-gray-500"
                  }`}
                >
                  トンロー
                </button>
              </div>
              {editing.id !== null && (
                <p className="text-[10px] text-gray-400">
                  校舎は作成後に変更できません / Branch can't be changed after creation
                </p>
              )}
            </div>
            <div className="flex flex-col gap-1 text-sm">
              記録方法
              <span className="text-xs font-normal text-gray-500">Record type</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={editing.id !== null}
                  onClick={() => setEditing({ ...editing, kind: "roster" })}
                  className={`rounded-full border py-2 text-sm font-semibold disabled:opacity-50 ${
                    editing.kind === "roster"
                      ? "bg-blue-50 border-blue-400 text-blue-700 ring-2 ring-blue-500"
                      : "bg-white border-gray-300 text-gray-500"
                  }`}
                >
                  ロスターあり
                  <span className="block text-[10px] font-normal">Roster</span>
                </button>
                <button
                  type="button"
                  disabled={editing.id !== null}
                  onClick={() => setEditing({ ...editing, kind: "headcount" })}
                  className={`rounded-full border py-2 text-sm font-semibold disabled:opacity-50 ${
                    editing.kind === "headcount"
                      ? "bg-blue-50 border-blue-400 text-blue-700 ring-2 ring-blue-500"
                      : "bg-white border-gray-300 text-gray-500"
                  }`}
                >
                  人数のみ
                  <span className="block text-[10px] font-normal">Headcount only</span>
                </button>
              </div>
              <p className="text-[10px] text-gray-400">
                {editing.id !== null
                  ? "記録方法は作成後に変更できません / Record type can't be changed after creation"
                  : "「人数のみ」は生徒登録なしで、日ごとの合計/出席/欠席の人数だけを記録します / \"Headcount only\" skips student registration — just daily total/present/absent numbers"}
              </p>
            </div>
            <label className="flex flex-col gap-1 text-sm">
              クラス名（日本語）
              <span className="text-xs font-normal text-gray-500">
                Class name (Japanese) — shown as {editing.branch}　{editing.suffix || "..."}
              </span>
              <input
                type="text"
                value={editing.suffix}
                onChange={(e) => setEditing({ ...editing, suffix: e.target.value })}
                placeholder="例：小学生"
                autoFocus
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              英語名
              <span className="text-xs font-normal text-gray-500">English</span>
              <input
                type="text"
                value={editing.nameEn}
                onChange={(e) => setEditing({ ...editing, nameEn: e.target.value })}
                placeholder="e.g. Elementary School"
                className="border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setEditing(null)}
                disabled={saving}
                className="rounded-full bg-gray-100 text-gray-600 py-2.5 font-semibold disabled:opacity-40"
              >
                キャンセル / Cancel
              </button>
              <button
                onClick={saveEditing}
                disabled={saving || !editing.suffix.trim()}
                className="rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-sm py-2.5 font-semibold disabled:opacity-40"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteModal && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !deleting && setDeleteModal(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-sm flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            {!deleteFinalStep ? (
              <>
                <h2 className="text-lg font-bold text-center text-red-600">
                  完全に削除
                  <span className="block text-sm font-normal text-gray-500">
                    Delete permanently
                  </span>
                </h2>
                <p className="text-sm text-center text-gray-700 font-medium">
                  {deleteModal.branch}　{deleteModal.suffix}
                </p>
                <p className="text-xs text-gray-500 text-center">
                  このクラスに過去の生徒・出席記録があった場合、データ自体は残りますが
                  アプリの画面からは二度と見られなくなります。よろしいですか？
                  <span className="block mt-1">
                    Any past student/attendance records under this class name will still exist
                    in the spreadsheet, but will never be viewable through the app again. Continue?
                  </span>
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setDeleteModal(null)}
                    className="rounded-full bg-gray-100 text-gray-600 py-3 font-semibold"
                  >
                    キャンセル / Cancel
                  </button>
                  <button
                    onClick={() => setDeleteFinalStep(true)}
                    className="rounded-full bg-red-600 text-white py-3 font-semibold"
                  >
                    次へ / Next
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold text-center text-red-600">
                  完全に削除
                  <span className="block text-sm font-normal text-gray-500">
                    Delete permanently
                  </span>
                </h2>
                <div className="bg-red-50 border border-red-300 rounded-xl p-4">
                  <p className="text-sm text-red-800 font-semibold text-center">
                    ⚠ この削除は完全に永久的です。元に戻せません
                    <span className="block text-xs font-normal mt-1">
                      This deletion is permanent and cannot be undone.
                    </span>
                  </p>
                </div>
                {deleteError && (
                  <p className="text-red-600 text-sm text-center">{deleteError}</p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setDeleteFinalStep(false)}
                    disabled={deleting}
                    className="rounded-full bg-gray-100 text-gray-600 py-3 font-semibold disabled:opacity-40"
                  >
                    戻る / Back
                  </button>
                  <button
                    onClick={confirmDelete}
                    disabled={deleting}
                    className="rounded-full bg-red-600 text-white py-3 font-semibold disabled:opacity-40"
                  >
                    {deleting ? "削除中... / Deleting..." : "本当に削除する / Really delete"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
