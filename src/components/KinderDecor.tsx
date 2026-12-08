/** Kindergarten-style title and divider; colours follow the brand tokens in globals.css. */

/** App title block used on the Top and Login pages. */
export function KinderTitle({ small = false }: { small?: boolean }) {
  return (
    <div className="flex flex-col items-center">
      <p
        className={`font-bold tracking-wider text-brand-700 ${small ? "text-3xl" : "text-4xl"}`}
      >
        ゆめご
      </p>
      <p className="text-[11px] tracking-[0.2em] text-gray-500 uppercase">
        Yumego · Attendance
      </p>
    </div>
  );
}

/** Soft scalloped divider. */
export function WaveDivider({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 240 12"
      preserveAspectRatio="none"
      className={`w-full h-3 ${className}`}
      aria-hidden="true"
    >
      <path
        d="M0 6 Q10 0 20 6 T40 6 T60 6 T80 6 T100 6 T120 6 T140 6 T160 6 T180 6 T200 6 T220 6 T240 6"
        fill="none"
        stroke="var(--brand-300)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
