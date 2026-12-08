/**
 * Kindergarten-style decorations (幼稚園テーマ). All colours come from the
 * palette CSS variables in globals.css, so they follow whichever palette
 * is active. Outlines use the ink colour -- Japanese 幼稚園 sites favour
 * illustrations with a clear outline over soft, outline-less shapes.
 */

const INK = "var(--ink)";

/** Little scene: sun, clouds, a school house with a flag, on a hill. */
export function SchoolScene({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 320 110"
      className={className}
      role="img"
      aria-label="ようちえん / Kindergarten"
    >
      {/* hill */}
      <path
        d="M0 104 Q80 74 160 92 T320 88 L320 110 L0 110 Z"
        fill="var(--accent-a)"
        stroke={INK}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      {/* sun */}
      <g stroke={INK} strokeWidth="2" strokeLinecap="round">
        {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
          <line
            key={a}
            x1="40"
            y1="16"
            x2="40"
            y2="9"
            transform={`rotate(${a} 40 34)`}
          />
        ))}
        <circle cx="40" cy="34" r="13" fill="var(--brand-300)" />
      </g>
      <circle cx="36" cy="32" r="1.6" fill={INK} />
      <circle cx="44" cy="32" r="1.6" fill={INK} />
      <path d="M35.5 37 Q40 41 44.5 37" fill="none" stroke={INK} strokeWidth="1.8" strokeLinecap="round" />
      {/* clouds */}
      <path
        d="M236 34 q0-10 11-10 q4-9 15-6 q8-6 15 2 q10 0 10 9 q0 7-8 7 h-37 q-6 0-6-2 Z"
        fill="#fff"
        stroke={INK}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M92 22 q0-7 8-7 q3-6 10-4 q6-4 11 2 q7 0 7 6 q0 5-6 5 h-25 q-5 0-5-2 Z"
        fill="#fff"
        stroke={INK}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      {/* school house */}
      <g stroke={INK} strokeWidth="2" strokeLinejoin="round">
        <line x1="160" y1="44" x2="160" y2="24" />
        <path d="M160 24 l14 4 l-14 4 Z" fill="var(--accent-b)" />
        <rect x="128" y="62" width="64" height="32" fill="#fff" />
        <path d="M122 64 L160 42 L198 64 Z" fill="var(--brand-500)" />
        <circle cx="160" cy="55" r="5" fill="#fff" />
        <rect x="153" y="74" width="14" height="20" rx="2" fill="var(--brand-200)" />
        <rect x="136" y="70" width="11" height="10" rx="2" fill="var(--accent-b)" />
        <rect x="173" y="70" width="11" height="10" rx="2" fill="var(--accent-b)" />
      </g>
      {/* flowers */}
      {[
        [78, 92],
        [226, 90],
        [262, 94],
      ].map(([x, y]) => (
        <g key={`${x}`} stroke={INK} strokeWidth="1.5">
          <line x1={x} y1={y} x2={x} y2={y + 9} />
          <circle cx={x} cy={y} r="4.5" fill="var(--brand-200)" />
          <circle cx={x} cy={y} r="1.6" fill="var(--accent-b)" />
        </g>
      ))}
    </svg>
  );
}

/** App title block used on the Top and Login pages. */
export function KinderTitle({ small = false }: { small?: boolean }) {
  return (
    <div className="flex flex-col items-center">
      <SchoolScene className={small ? "w-56 h-auto" : "w-64 sm:w-72 h-auto"} />
      <p
        className={`font-bold tracking-wider text-brand-700 ${small ? "text-2xl" : "text-3xl"} -mt-1`}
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
