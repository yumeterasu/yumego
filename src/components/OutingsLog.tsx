"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useExtraClasses } from "@/hooks/useExtraClasses";
import { CLASSES, type Branch, branchToEnglish, classNameToBranchGrade } from "@/lib/classes";
import { apiFetch, SessionExpiredError } from "@/lib/apiFetch";
import { SkeletonRows } from "@/components/Skeleton";
import type { OutingDestination, OutingLog, Teacher } from "@/lib/sheets";
import Select from "@/components/Select";
import { useStaffLang, StaffLangSwitch, type StaffLang } from "@/components/StaffLang";

// Text language. The admin page keeps the usual "日本語 / English" ("both").
// The staff page (/staff) shows ONE language, chosen with the EN / ไทย /
// 日本語 switch. `bi` is for one-line strings, <Bil> for the "Japanese,
// English underneath" pairs, `one` for spots that never show both.
// Thai comes from TH, keyed by the English text (missing -> English).
type Lang = StaffLang | "both";

const TH: Record<string, string> = {
  Cancel: "ยกเลิก",
  "Change branch": "เปลี่ยนสาขา",
  "Choose your branch": "เลือกสาขา",
  Class: "ห้องเรียน",
  Date: "วันที่",
  "Departure sign": "ผู้เซ็นตอนออก",
  "Departure time": "เวลาออก",
  "Destination/notes (optional)": "สถานที่/หมายเหตุ (ไม่บังคับ)",
  Edit: "แก้ไข",
  "Edit record": "แก้ไขบันทึก",
  "Entry/Exit Log": "บันทึกเข้า-ออก",
  "Failed to load data": "โหลดข้อมูลไม่สำเร็จ",
  "Failed to save": "บันทึกไม่สำเร็จ",
  Headcount: "จำนวนเด็ก",
  Name: "ชื่อ",
  "Next month": "เดือนถัดไป",
  "Previous month": "เดือนก่อน",
  "No records yet this month": "เดือนนี้ยังไม่มีบันทึก",
  None: "ไม่เลือก",
  "Not back yet": "ยังไม่กลับ",
  "Please enter a valid headcount": "กรุณาใส่จำนวนเด็กให้ถูกต้อง",
  "Record departure": "บันทึกออกจากห้อง",
  "＋ Record departure": "＋ บันทึกออกจากห้อง",
  "Record return": "บันทึกกลับเข้าห้อง",
  "Return sign": "ผู้เซ็นตอนกลับ",
  "Return time": "เวลากลับ",
  Save: "บันทึก",
  "Saving...": "กำลังบันทึก...",
  "Your session has expired": "หมดเวลาเข้าสู่ระบบ",
  "Date, class, departure time, and departure sign are required":
    "กรุณาใส่วันที่ ห้องเรียน เวลาออก และผู้เซ็นตอนออก",
  "Please enter the return time and return sign": "กรุณาใส่เวลากลับและผู้เซ็นตอนกลับ",
  "Pick the destination from the list, or type your own": "เลือกสถานที่จากรายการ หรือพิมพ์เอง",
  "e.g. 15": "เช่น 15",
  "e.g. a nearby park": "เช่น สวนสาธารณะใกล้ ๆ",
  "🔄 Retry": "🔄 ลองใหม่",
  "🔄 Reload page": "🔄 โหลดหน้าใหม่",
  children: "คน",
  Departed: "ออก",
  Returned: "กลับ",
};

function one(lang: Lang, ja: string, en: string) {
  if (lang === "en") return en;
  if (lang === "th") return TH[en] ?? en;
  return ja;
}

function bi(lang: Lang, ja: string, en: string) {
  if (lang === "both") return `${ja} / ${en}`;
  return one(lang, ja, en);
}

function Bil({
  lang,
  ja,
  en,
  enClassName,
}: {
  lang: Lang;
  ja: string;
  en: string;
  enClassName: string;
}) {
  if (lang !== "both") return <>{one(lang, ja, en)}</>;
  return (
    <>
      {ja}
      <span className={enClassName}>{en}</span>
    </>
  );
}

const MONTHS_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const STAFF_GRADE_EN = { 長: "5 Years", 中: "4 Years", 少: "3 Years" } as const;

// "プロンポン　年長" -> "Phrom Phong 5 Years"; a Master-managed class such as
// "プロンポン　プレスクール" -> "Phrom Phong Preschool" (its English name comes
// from the ExtraClasses sheet, loaded via useExtraClasses). The class's real
// (Japanese) name is still what gets saved -- this is display only.
function staffClassLabel(className: string, extraEnNames: Record<string, string>) {
  const bg = classNameToBranchGrade(className);
  if (bg) return `${branchToEnglish(bg.branch)} ${STAFF_GRADE_EN[bg.grade]}`;
  const [branch, suffix] = className.split("　");
  const branchEn =
    branch === "プロンポン" || branch === "トンロー" ? branchToEnglish(branch) : branch;
  // The sheet's English name wins; the two known classes have a built-in
  // fallback so no Japanese flashes in before useExtraClasses() has loaded.
  const KNOWN_EN: Record<string, string> = { 小学生: "Elementary School", プレスクール: "Preschool" };
  const en = extraEnNames[className] || KNOWN_EN[suffix] || suffix;
  return `${branchEn} ${en}`;
}

const MONTHS_TH = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];
const STAFF_GRADE_TH = { 長: "5 ขวบ", 中: "4 ขวบ", 少: "3 ขวบ" } as const;

function branchToThai(branch: string) {
  if (branch === "プロンポン") return "พร้อมพงษ์";
  if (branch === "トンロー") return "ทองหล่อ";
  return branch;
}

// "プロンポン　年長" -> "พร้อมพงษ์ 5 ขวบ". Extra classes without a Thai name
// below fall back to their English name (from the ExtraClasses sheet).
function staffClassLabelTh(className: string, extraEnNames: Record<string, string>) {
  const bg = classNameToBranchGrade(className);
  if (bg) return `${branchToThai(bg.branch)} ${STAFF_GRADE_TH[bg.grade]}`;
  const [branch, suffix] = className.split("　");
  const KNOWN_TH: Record<string, string> = { 小学生: "ประถม", プレスクール: "เตรียมอนุบาล" };
  const th = KNOWN_TH[suffix] || extraEnNames[className] || suffix;
  return `${branchToThai(branch)} ${th}`;
}

// Thai for destinations, whichever language they were typed in:
// "フットサルコート" -> "สนามฟุตซอล (フットサルコート)". Display only, like the
// English one below. English keys are lower case (matched ignoring case).
const PLACE_TH: Record<string, string> = {
  プロンポン園: "โรงเรียนสาขาพร้อมพงษ์",
  フットサルコート: "สนามฟุตซอล",
  園庭: "สนามของโรงเรียน",
  英語: "คาบภาษาอังกฤษ",
  博物館: "พิพิธภัณฑ์",
  サッカー: "ฟุตบอล",
  ヴァネッサ幼稚園: "โรงเรียนอนุบาลวาเนสซ่า",
  しろくまカフェ: "คาเฟ่ชิโรคุมะ",
  "benchasiri park": "สวนเบญจสิริ",
  pool: "สระว่ายน้ำ",
  "post office": "ไปรษณีย์",
  yamaha: "ยามาฮ่า",
};

function placeThai(text: string) {
  const t = text.trim();
  const th = PLACE_TH[t] ?? PLACE_TH[t.toLowerCase()];
  return th ? `${th} (${t})` : text;
}

// English for destinations/notes that Japanese staff type in Japanese, so
// Thai staff can read them: "フットサルコート" -> "Futsal court (フットサルコート)".
// Display only -- the Japanese text is still what gets saved and matched
// (the summary page and the destination list compare by the saved text).
// Text not in this list is shown as typed; add new words here as they appear.
const PLACE_EN: Record<string, string> = {
  プロンポン園: "Phrom Phong School",
  フットサルコート: "Futsal court",
  園庭: "School yard",
  英語: "English class",
  博物館: "Museum",
  サッカー: "Soccer",
  ヴァネッサ幼稚園: "Vanessa Kindergarten",
  しろくまカフェ: "Shirokuma Cafe",
};

function placeEnglish(text: string) {
  const en = PLACE_EN[text.trim()];
  return en ? `${en} (${text.trim()})` : text;
}

// The other way round, for the 日本語 view: English that Thai staff type ->
// "プール（pool）". Matched ignoring upper/lower case ("Pool" = "pool").
const PLACE_JA: Record<string, string> = {
  "benchasiri park": "ベンチャシリ公園",
  pool: "プール",
  "post office": "郵便局",
  yamaha: "ヤマハ",
};

function placeJapanese(text: string) {
  const ja = PLACE_JA[text.trim().toLowerCase()];
  return ja ? `${ja}（${text.trim()}）` : text;
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function todayDateString() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function nowTimeString() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// 退室確認サイン/入室確認サイン用 -- 先生登録（管理メニュー）のリストから選ぶ。
// 自由入力欄はリストから選んでいない間ずっと出しっぱなしなので、「選択なし」
// を選ぶことと自由入力欄に直接打つことは最初から同じ状態 -- 以前あった
// 「その他（自由入力）」という別項目は、選んでも選択なしと同じ結果にしか
// ならない（常に "" に戻るだけ）死んだ選択肢だったため削除した。
function TeacherSignField({
  ja,
  en,
  value,
  onChange,
  teachers,
  lang,
}: {
  ja: string;
  en: string;
  value: string;
  onChange: (value: string) => void;
  teachers: Teacher[];
  lang: Lang;
}) {
  const isFromList = teachers.some((t) => t.name === value);
  return (
    <label className="flex flex-col gap-1 text-sm flex-1 min-w-0">
      <Bil lang={lang} ja={ja} en={en} enClassName="text-xs font-normal text-gray-500" />
      <Select
        value={isFromList ? value : ""}
        onChange={onChange}
        options={[
          { value: "", label: bi(lang, "選択なし", "None") },
          ...teachers.map((t) => ({ value: t.name, label: t.name })),
        ]}
        className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white flex items-center justify-between gap-2"
      />
      {(value === "" || !isFromList) && (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={bi(lang, "名前", "Name")}
          className="border border-gray-300 rounded-lg px-3 py-2 mt-1"
        />
      )}
    </label>
  );
}

type FormMode = "add" | "return" | "edit";

type FormState = {
  mode: FormMode;
  id?: string;
  date: string;
  className: string;
  headcount: string; // kept as text while editing, parsed on submit
  departureTime: string;
  departureSign: string;
  returnTime: string;
  returnSign: string;
  description: string;
};

// 退室確認サイン/入室確認サインは常に空欄スタート -- 毎回手動で選んでもらう
// （以前あった「今開いているクラス自身の担当を自動で入れる」動作は廃止）。
function blankAddForm(defaultClassName: string): FormState {
  return {
    mode: "add",
    date: todayDateString(),
    className: defaultClassName,
    headcount: "",
    departureTime: nowTimeString(),
    departureSign: "",
    returnTime: "",
    returnSign: "",
    description: "",
  };
}

function toEditForm(entry: OutingLog, mode: FormMode): FormState {
  return {
    mode,
    id: entry.id,
    date: entry.date,
    className: entry.className,
    headcount: String(entry.headcount),
    departureTime: entry.departureTime,
    departureSign: entry.departureSign,
    returnTime: mode === "return" ? nowTimeString() : entry.returnTime,
    returnSign: entry.returnSign,
    description: entry.description,
  };
}

/**
 * The 入退出記録 log. Used by two pages:
 *  - /dashboard/outings  (staff = false): the full page behind the main login.
 *  - /staff              (staff = true):  what Thai staff see with the staff
 *    code. Same screen, but without the pieces they should not use: the
 *    summary link, the link home, deleting a record, and editing the shared
 *    destination list. proxy.ts enforces the same limits on the API side, so
 *    hiding the buttons here is convenience, not the security boundary.
 * Must be rendered inside <Suspense> (it reads the URL's search params).
 */
export default function OutingsLog({ staff = false }: { staff?: boolean }) {
  const searchParams = useSearchParams();
  const branch = (searchParams.get("branch") ?? "") as Branch | "";
  const { activeClasses, enNames } = useExtraClasses();
  const [staffLang, setStaffLang] = useStaffLang();
  const lang: Lang = staff ? staffLang : "both";
  const classLabel = (c: string) =>
    lang === "en" ? staffClassLabel(c, enNames) : lang === "th" ? staffClassLabelTh(c, enNames) : c;
  const placeLabel = (text: string) =>
    lang === "en" ? placeEnglish(text) : lang === "ja" ? placeJapanese(text) : lang === "th" ? placeThai(text) : text;

  const now = new Date();
  const yearParamRaw = searchParams.get("year");
  const monthParamRaw = searchParams.get("month");
  const yearParam = Number(yearParamRaw);
  const monthParam = Number(monthParamRaw);
  const hasValidMonthParam =
    yearParamRaw !== null &&
    monthParamRaw !== null &&
    Number.isInteger(yearParam) &&
    monthParam >= 1 &&
    monthParam <= 12;
  const [year, setYear] = useState(hasValidMonthParam ? yearParam : now.getFullYear());
  const [month, setMonth] = useState(hasValidMonthParam ? monthParam : now.getMonth() + 1); // 1-based

  const [entries, setEntries] = useState<OutingLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Registered destinations (school-wide, not month/class scoped) — loaded
  // once on mount, managed via a small add/delete list below the log.
  const [destinations, setDestinations] = useState<OutingDestination[]>([]);
  const [newDestinationName, setNewDestinationName] = useState("");
  const [addingDestination, setAddingDestination] = useState(false);
  const [destinationError, setDestinationError] = useState<string | null>(null);

  // 退室確認サイン/入室確認サインをリストから選べるようにする（手入力の
  // 代わり）-- 行き先と同じ select + その他(自由入力) のパターン。全ての
  // 先生ではなく、クラス管理でこの支店（プロンポン/トンロー）のどこかの
  // クラスに割り当てられている先生だけに絞る（例：プロンポンなら年長/
  // 年中/年少の担当3人だけ、トンローの先生は出さない）。デフォルト値は
  // 今開いているクラス自身の担当（設定されていれば）。
  const [classTeacherAssignments, setClassTeacherAssignments] = useState<
    { className: string; teacherId: string; teacherName: string }[]
  >([]);

  const yearMonth = `${year}-${pad2(month)}`;

  const branchRegularClasses = branch ? CLASSES.filter((c) => c.startsWith(branch)) : [];
  const branchExtraClasses = branch
    ? activeClasses.filter((c) => c.branch === branch).map((c) => `${branch}　${c.suffix}`)
    : [];
  const branchClasses = [...branchRegularClasses, ...branchExtraClasses];

  const load = useCallback(async () => {
    if (!branch) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(
        `/api/outings?branch=${encodeURIComponent(branch)}&month=${yearMonth}`
      );
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      setEntries(data.entries ?? []);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setError("__SESSION_EXPIRED__");
      } else {
        setError("__LOAD_FAILED__");
      }
    } finally {
      setLoading(false);
    }
  }, [branch, yearMonth]);

  const loadDestinations = useCallback(async () => {
    try {
      const res = await fetch("/api/outings/destinations");
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      setDestinations(data.destinations ?? []);
    } catch {
      // non-fatal — the "その他" free-text fallback still works either way
    }
  }, []);

  const loadTeachers = useCallback(async () => {
    try {
      const res = await fetch("/api/class-teacher");
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      setClassTeacherAssignments(data.assignments ?? []);
    } catch {
      // non-fatal — free-text entry still works either way
    }
  }, []);

  const branchTeachers: Teacher[] = Array.from(
    new Map(
      classTeacherAssignments
        .filter((a) => a.className.startsWith(branch))
        .map((a) => [a.teacherId, { id: a.teacherId, name: a.teacherName }])
    ).values()
  );

  useEffect(() => {
    if (!branch) return;
    load();
    loadDestinations();
    loadTeachers();
  }, [branch, load, loadDestinations, loadTeachers]);

  async function addDestination() {
    const name = newDestinationName.trim();
    if (!name) return;
    setAddingDestination(true);
    setDestinationError(null);
    try {
      const res = await fetch("/api/outings/destinations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error("failed");
      const { id } = await res.json();
      setDestinations((prev) => [...prev, { id, name }]);
      setNewDestinationName("");
    } catch {
      setDestinationError("追加に失敗しました / Failed to add");
    } finally {
      setAddingDestination(false);
    }
  }

  async function deleteDestination(destination: OutingDestination) {
    if (
      !window.confirm(
        `「${destination.name}」を削除しますか？\nDelete "${destination.name}"?`
      )
    ) {
      return;
    }
    setDestinationError(null);
    try {
      const res = await fetch(
        `/api/outings/destinations?id=${encodeURIComponent(destination.id)}`,
        { method: "DELETE" }
      );
      if (!res.ok) throw new Error("failed");
      setDestinations((prev) => prev.filter((d) => d.id !== destination.id));
    } catch {
      setDestinationError("削除に失敗しました / Failed to delete");
    }
  }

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

  function openAddForm() {
    setFormError(null);
    setForm(blankAddForm(branchClasses[0] ?? ""));
  }

  function openReturnForm(entry: OutingLog) {
    setFormError(null);
    setForm(toEditForm(entry, "return"));
  }

  function openEditForm(entry: OutingLog) {
    setFormError(null);
    setForm(toEditForm(entry, "edit"));
  }

  async function submitForm() {
    if (!form || !branch) return;
    const headcountNum = Number(form.headcount);

    if (form.mode === "add" || form.mode === "edit") {
      if (!form.date || !form.className || !form.departureTime || !form.departureSign.trim()) {
        setFormError(
          bi(
            lang,
            "日付・クラス・退室時間・退室確認サインは必須です",
            "Date, class, departure time, and departure sign are required"
          )
        );
        return;
      }
      if (!Number.isFinite(headcountNum) || headcountNum < 0) {
        setFormError(bi(lang, "人数を正しく入力してください", "Please enter a valid headcount"));
        return;
      }
    }
    if (form.mode === "return") {
      if (!form.returnTime || !form.returnSign.trim()) {
        setFormError(
          bi(
            lang,
            "入室時間と入室確認サインを入力してください",
            "Please enter the return time and return sign"
          )
        );
        return;
      }
    }

    setSaving(true);
    setFormError(null);
    const payload = {
      date: form.date,
      className: form.className,
      headcount: Math.floor(headcountNum),
      departureTime: form.departureTime,
      departureSign: form.departureSign.trim(),
      returnTime: form.returnTime,
      returnSign: form.returnSign.trim(),
      description: form.description,
    };
    try {
      const res = await fetch("/api/outings", {
        method: form.mode === "add" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form.id ? { id: form.id, ...payload } : payload),
      });
      if (!res.ok) throw new Error("failed");
      setForm(null);
      await load();
    } catch {
      setFormError(bi(lang, "保存に失敗しました", "Failed to save"));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(entry: OutingLog) {
    const label = entry.description ? `（${entry.description}）` : "";
    if (
      !window.confirm(
        `${entry.date} ${entry.departureTime} 退室の記録${label}を削除しますか？\nDelete the ${entry.date} ${entry.departureTime} departure record${entry.description ? ` (${entry.description})` : ""}?`
      )
    ) {
      return;
    }
    setError(null);
    try {
      const res = await fetch(`/api/outings?id=${encodeURIComponent(entry.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("failed");
      setEntries((prev) => prev.filter((e) => e.id !== entry.id));
    } catch {
      setError("削除に失敗しました / Failed to delete");
    }
  }

  if (!branch && staff) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-4 w-full max-w-xs">
          <StaffLangSwitch lang={staffLang} onChange={setStaffLang} />
          <h1 className="text-xl font-bold text-center">{bi(lang, "入退出記録", "Entry/Exit Log")}</h1>
          <p className="text-sm text-gray-500 text-center">
            {bi(lang, "支店を選んでください", "Choose your branch")}
          </p>
          {(["プロンポン", "トンロー"] as Branch[]).map((b) => (
            <Link
              key={b}
              href={`/staff?branch=${encodeURIComponent(b)}`}
              className="w-full rounded-full bg-green-600 text-white py-4 text-center text-lg font-semibold"
            >
              {lang === "en" ? branchToEnglish(b) : lang === "th" ? branchToThai(b) : b}
            </Link>
          ))}
        </div>
      </main>
    );
  }

  if (!branch) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6">
        <div className="text-center flex flex-col items-center gap-3">
          <p className="text-gray-500 text-sm">
            支店が選択されていません
            <span className="block text-xs">No branch selected</span>
          </p>
          <Link href="/" className="text-blue-600 underline text-sm">
            トップページに戻る / Back to top page
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen p-4 sm:p-6 flex flex-col gap-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold">
            {lang === "en" ? `${branchToEnglish(branch)} Entry/Exit Log` : lang === "th" ? `บันทึกเข้า-ออก ${branchToThai(branch)}` : `${branch} 入退出記録`}
          </h1>
          {!staff && (
            <p className="text-xs text-gray-400">
              {branchToEnglish(branch)} · Entry/Exit Log
            </p>
          )}
          <p className="text-sm text-gray-500">
            {lang === "en" || lang === "th" ? (
              one(lang, "", "Pick the destination from the list, or type your own")
            ) : lang === "ja" ? (
              "行き先はリストから選ぶか、自由入力できます"
            ) : (
              <>
                行き先は登録済みのリストから選ぶか、自由入力できます
                <span className="block text-xs">
                  Pick the destination from the registered list, or type your own
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          {staff ? (
            <>
              <StaffLangSwitch lang={staffLang} onChange={setStaffLang} />
              <Link
                href="/staff"
                className="rounded-full bg-gray-100 text-gray-600 px-4 py-2.5 text-sm font-semibold"
              >
                {bi(lang, "支店を変更", "Change branch")}
              </Link>
            </>
          ) : (
            <>
              <Link
                href={`/dashboard/outings/summary?branch=${encodeURIComponent(branch)}&year=${year}&month=${month}`}
                className="rounded-full bg-gray-100 text-gray-600 px-4 py-2.5 text-sm font-semibold"
              >
                入退出まとめ
                <span className="block text-[10px] font-normal opacity-70">Summary</span>
              </Link>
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

      <div className="flex items-center justify-center gap-4">
        <button
          onClick={goPrevMonth}
          className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
          aria-label={bi(lang, "前の月", "Previous month")}
        >
          ◀
        </button>
        <p className={`text-lg font-bold text-center ${lang === "en" || lang === "th" ? "w-44 whitespace-nowrap" : "w-32"}`}>
          {lang === "en" ? `${MONTHS_EN[month - 1]} ${year}` : lang === "th" ? `${MONTHS_TH[month - 1]} ${year}` : `${year}年${month}月`}
        </p>
        <button
          onClick={goNextMonth}
          className="rounded-full bg-gray-100 text-gray-600 w-9 h-9 flex items-center justify-center"
          aria-label={bi(lang, "次の月", "Next month")}
        >
          ▶
        </button>
      </div>

      <button
        onClick={openAddForm}
        className="self-center rounded-full bg-green-600 text-white px-5 py-2.5 text-sm font-semibold"
      >
        <Bil lang={lang} ja="＋ 退室を記録" en="＋ Record departure" enClassName="block text-[10px] font-normal opacity-70" />
      </button>

      {error && (
        <div className="flex flex-col items-center gap-2">
          <p className="text-red-600 text-sm text-center">
            {error === "__SESSION_EXPIRED__"
              ? bi(lang, "セッションの有効期限が切れました", "Your session has expired")
              : error === "__LOAD_FAILED__"
                ? bi(lang, "データの取得に失敗しました", "Failed to load data")
                : error}
          </p>
          <button
            onClick={error === "__SESSION_EXPIRED__" ? () => window.location.reload() : () => load()}
            className="rounded-full bg-blue-600 hover:bg-blue-700 text-white px-8 py-4 text-base font-semibold"
          >
            {lang === "en" || lang === "th" ? (
              one(lang, "", error === "__SESSION_EXPIRED__" ? "🔄 Reload page" : "🔄 Retry")
            ) : lang === "ja" ? (
              error === "__SESSION_EXPIRED__" ? "🔄 ページを再読み込み" : "🔄 再読み込み"
            ) : (
              <>
                {error === "__SESSION_EXPIRED__" ? "🔄 ページを再読み込み" : "🔄 再読み込み"}
                <span className="block text-xs font-normal opacity-80">
                  {error === "__SESSION_EXPIRED__" ? "Reload page" : "Retry"}
                </span>
              </>
            )}
          </button>
        </div>
      )}

      {loading ? (
        <div className="max-w-2xl w-full mx-auto">
          <SkeletonRows count={4} />
        </div>
      ) : entries.length === 0 ? (
        <p className="text-gray-400 text-sm text-center py-8">
          <Bil lang={lang} ja="この月の記録はまだありません" en="No records yet this month" enClassName="block text-xs" />
        </p>
      ) : (
        <div className="flex flex-col gap-2 max-w-2xl w-full mx-auto">
          {entries.map((entry) => {
            const isBack = entry.returnTime !== "";
            const paren = (name: string) => (lang === "en" || lang === "th" ? ` (${name})` : `（${name}）`);
            return (
              <div
                key={entry.id}
                className={`border rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap ${
                  isBack ? "border-gray-300" : "border-amber-400 bg-amber-50/50"
                }`}
              >
                <div>
                  <p className="font-semibold">
                    {classLabel(entry.className)}　{entry.date}　{entry.headcount}
                    {lang === "both" || lang === "ja" ? "人" : ` ${one(lang, "人", "children")}`}
                    {entry.description ? `　${placeLabel(entry.description)}` : ""}
                  </p>
                  <p className="text-sm text-gray-600">
                    {one(lang, "退室", "Departed")} {entry.departureTime}
                    {entry.departureSign ? paren(entry.departureSign) : ""}
                    {"　"}
                    {isBack ? (
                      <>
                        {one(lang, "入室", "Returned")} {entry.returnTime}
                        {entry.returnSign ? paren(entry.returnSign) : ""}
                      </>
                    ) : (
                      <span className="text-amber-700 font-semibold">
                        {bi(lang, "未入室", "Not back yet")}
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {!isBack && (
                    <button
                      onClick={() => openReturnForm(entry)}
                      className="rounded-full bg-amber-500 text-white px-3 py-1.5 text-xs font-semibold"
                    >
                      <Bil lang={lang} ja="入室を記録" en="Record return" enClassName="block text-[9px] font-normal opacity-80" />
                    </button>
                  )}
                  {/* Staff can only record a departure and its return --
                      no editing or deleting saved records (the API
                      enforces the same, see /api/outings PATCH). */}
                  {!staff && (
                    <button
                      onClick={() => openEditForm(entry)}
                      className="rounded-full bg-gray-100 text-gray-600 px-3 py-1.5 text-xs font-semibold"
                    >
                      {bi(lang, "編集", "Edit")}
                    </button>
                  )}
                  {!staff && (
                    <button
                      onClick={() => handleDelete(entry)}
                      className="rounded-full border border-red-300 text-red-600 px-3 py-1.5 text-xs font-semibold"
                    >
                      削除 / Delete
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!staff && (
      <div className="border rounded-xl p-4 max-w-2xl w-full mx-auto flex flex-col gap-3">
        <h2 className="font-semibold text-sm text-gray-700">
          行き先の登録リスト
          <span className="block text-xs font-normal text-gray-400">
            Registered destinations (shared by both branches)
          </span>
        </h2>
        {destinations.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {destinations.map((d) => (
              <span
                key={d.id}
                className="inline-flex items-center gap-1 rounded-full bg-gray-100 text-gray-700 pl-3 pr-1.5 py-1 text-sm"
              >
                {d.name}
                <button
                  onClick={() => deleteDestination(d)}
                  aria-label={`${d.name}を削除`}
                  className="text-gray-400 hover:text-red-500 px-1"
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newDestinationName}
            onChange={(e) => setNewDestinationName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addDestination();
            }}
            placeholder="新しい行き先（例：近所の公園）/ New destination"
            disabled={addingDestination}
            className="rounded-full border border-gray-300 px-4 py-2 text-sm flex-1"
          />
          <button
            onClick={addDestination}
            disabled={addingDestination || !newDestinationName.trim()}
            className="rounded-full bg-green-600 text-white px-4 py-2 text-sm font-semibold disabled:opacity-40 shrink-0"
          >
            ＋ 追加 / Add
          </button>
        </div>
        {destinationError && <p className="text-red-600 text-sm">{destinationError}</p>}
      </div>
      )}

      {form && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-6 z-50"
          onClick={() => !saving && setForm(null)}
        >
          <div
            className="bg-white rounded-2xl p-5 w-full max-w-sm flex flex-col gap-3 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-bold text-lg">
              {form.mode === "add" && (
                <Bil lang={lang} ja="退室を記録" en="Record departure" enClassName="block text-sm font-normal text-gray-500" />
              )}
              {form.mode === "return" && (
                <Bil lang={lang} ja="入室を記録" en="Record return" enClassName="block text-sm font-normal text-gray-500" />
              )}
              {form.mode === "edit" && (
                <Bil lang={lang} ja="記録を編集" en="Edit record" enClassName="block text-sm font-normal text-gray-500" />
              )}
            </h2>

            {form.mode !== "return" && (
              <>
                <label className="flex flex-col gap-1 text-sm">
                  <Bil lang={lang} ja="日付" en="Date" enClassName="text-xs font-normal text-gray-500" />
                  <input
                    type="date"
                    value={form.date}
                    onChange={(e) => setForm((f) => (f ? { ...f, date: e.target.value } : f))}
                    className="border border-gray-300 rounded-lg px-3 py-2"
                  />
                </label>

                <label className="flex flex-col gap-1 text-sm">
                  <Bil lang={lang} ja="クラス" en="Class" enClassName="text-xs font-normal text-gray-500" />
                  <Select
                    value={form.className}
                    onChange={(value) =>
                      setForm((f) => (f ? { ...f, className: value } : f))
                    }
                    options={branchClasses.map((c) => ({ value: c, label: classLabel(c) }))}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white flex items-center justify-between gap-2"
                  />
                </label>

                <label className="flex flex-col gap-1 text-sm">
                  <Bil lang={lang} ja="人数" en="Headcount" enClassName="text-xs font-normal text-gray-500" />
                  <input
                    type="number"
                    min={0}
                    value={form.headcount}
                    onChange={(e) =>
                      setForm((f) => (f ? { ...f, headcount: e.target.value } : f))
                    }
                    placeholder={one(lang, "例：15", "e.g. 15")}
                    className="border border-gray-300 rounded-lg px-3 py-2"
                  />
                </label>

                <div className="flex gap-3">
                  <label className="flex flex-col gap-1 text-sm flex-1">
                    <Bil lang={lang} ja="退室時間" en="Departure time" enClassName="text-xs font-normal text-gray-500" />
                    <input
                      type="time"
                      value={form.departureTime}
                      onChange={(e) =>
                        setForm((f) => (f ? { ...f, departureTime: e.target.value } : f))
                      }
                      className="border border-gray-300 rounded-lg px-3 py-2"
                    />
                  </label>
                  <TeacherSignField
                    ja="退室確認サイン"
                    en="Departure sign"
                    value={form.departureSign}
                    onChange={(value) =>
                      setForm((f) => (f ? { ...f, departureSign: value } : f))
                    }
                    teachers={branchTeachers}
                    lang={lang}
                  />
                </div>

                <label className="flex flex-col gap-1 text-sm">
                  <Bil lang={lang} ja="行き先・内容（任意）" en="Destination/notes (optional)" enClassName="text-xs font-normal text-gray-500" />
                  <Select
                    value={
                      destinations.some((d) => d.name === form.description)
                        ? form.description
                        : ""
                    }
                    onChange={(value) =>
                      setForm((f) => (f ? { ...f, description: value } : f))
                    }
                    options={[
                      { value: "", label: bi(lang, "選択なし", "None") },
                      ...destinations.map((d) => ({ value: d.name, label: placeLabel(d.name) })),
                    ]}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white flex items-center justify-between gap-2"
                  />
                  {(form.description === "" ||
                    !destinations.some((d) => d.name === form.description)) && (
                    <input
                      type="text"
                      value={form.description}
                      onChange={(e) =>
                        setForm((f) => (f ? { ...f, description: e.target.value } : f))
                      }
                      placeholder={one(lang, "例：近所の公園", "e.g. a nearby park")}
                      className="border border-gray-300 rounded-lg px-3 py-2 mt-1"
                    />
                  )}
                </label>
              </>
            )}

            {(form.mode === "return" || form.mode === "edit") && (
              <div className="flex gap-3">
                <label className="flex flex-col gap-1 text-sm flex-1">
                  <Bil lang={lang} ja="入室時間" en="Return time" enClassName="text-xs font-normal text-gray-500" />
                  <input
                    type="time"
                    value={form.returnTime}
                    onChange={(e) =>
                      setForm((f) => (f ? { ...f, returnTime: e.target.value } : f))
                    }
                    className="border border-gray-300 rounded-lg px-3 py-2"
                  />
                </label>
                <TeacherSignField
                  ja="入室確認サイン"
                  en="Return sign"
                  value={form.returnSign}
                  onChange={(value) => setForm((f) => (f ? { ...f, returnSign: value } : f))}
                  teachers={branchTeachers}
                  lang={lang}
                />
              </div>
            )}

            {formError && <p className="text-red-600 text-sm">{formError}</p>}

            <div className="grid grid-cols-2 gap-2 mt-1">
              <button
                onClick={() => setForm(null)}
                disabled={saving}
                className="rounded-full bg-gray-100 text-gray-600 px-4 py-2.5 text-sm font-semibold disabled:opacity-40"
              >
                {bi(lang, "キャンセル", "Cancel")}
              </button>
              <button
                onClick={submitForm}
                disabled={saving}
                className="rounded-full bg-green-600 text-white px-4 py-2.5 text-sm font-semibold disabled:opacity-40"
              >
                {saving ? bi(lang, "保存中...", "Saving...") : bi(lang, "保存する", "Save")}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
