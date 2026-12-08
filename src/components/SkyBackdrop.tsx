/**
 * Decorative sky behind every page: a few clouds drifting slowly and the
 * occasional bird flying across. Sits fixed behind all content (-z-10,
 * pointer-events-none), so it never covers tables or blocks a tap; it's
 * hidden when printing and frozen for users who prefer reduced motion.
 * Pure CSS animation (see .sky-* in globals.css) -- no JS, no re-renders.
 */

const CLOUD_PATH =
  "M18 46 q-16 0-16-13 q0-12 14-13 q2-15 19-15 q11 0 17 9 q5-4 12-4 q14 0 15 14 q13 1 13 12 q0 10-12 10 Z";

const CLOUDS = [
  { top: "6%", width: 150, duration: 140, delay: -20, opacity: 0.95 },
  { top: "18%", width: 100, duration: 180, delay: -110, opacity: 0.85 },
  { top: "34%", width: 130, duration: 160, delay: -60, opacity: 0.7 },
  { top: "11%", width: 80, duration: 210, delay: -160, opacity: 0.8 },
  { top: "48%", width: 110, duration: 200, delay: -140, opacity: 0.55 },
];

const BIRDS = [
  { top: "14%", size: 28, duration: 38, delay: 2 },
  { top: "17%", size: 22, duration: 38, delay: 3.2 },
  { top: "26%", size: 24, duration: 52, delay: 24 },
];

export default function SkyBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 -z-10 overflow-hidden pointer-events-none print:hidden"
    >
      {CLOUDS.map((c, i) => (
        <svg
          key={`c${i}`}
          viewBox="0 0 96 50"
          className="sky-cloud"
          style={{
            top: c.top,
            width: c.width,
            opacity: c.opacity,
            animationDuration: `${c.duration}s`,
            animationDelay: `${c.delay}s`,
          }}
        >
          <path d={CLOUD_PATH} fill="#ffffff" stroke="#bfe0f4" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      ))}
      {BIRDS.map((b, i) => (
        <div
          key={`b${i}`}
          className="sky-bird"
          style={{
            top: b.top,
            animationDuration: `${b.duration}s`,
            animationDelay: `${b.delay}s`,
          }}
        >
          <svg
            viewBox="0 0 24 12"
            width={b.size}
            className="sky-bird-wings"
          >
            <path
              d="M1 4 Q6 0 12 7 Q18 0 23 4"
              fill="none"
              stroke="#4f7a99"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      ))}
    </div>
  );
}
