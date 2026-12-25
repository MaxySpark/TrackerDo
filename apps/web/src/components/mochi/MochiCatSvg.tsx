import { memo, useId } from "react";

export type MochiExpression =
  | "happy"
  | "talking"
  | "alert"
  | "hydrate"
  | "care"
  | "celebrate"
  | "focus"
  | "sleepy"
  | "surprised";

export type MochiActivity = "idle" | "walk" | "sit" | "cheer" | "sleep" | "carried" | "land";

export type MochiAgentState = "idle" | "running" | "waiting";

export function isChristmasWeek(date: Date = new Date()): boolean {
  const month = date.getMonth(); // 0-indexed: 11 === December
  const day = date.getDate();
  return month === 11 && day >= 20 && day <= 27;
}

export interface MochiCatSvgProps {
  expression?: MochiExpression;
  activity?: MochiActivity;
  talking?: boolean;
  listening?: boolean;
  agentState?: MochiAgentState;
  santaHat?: boolean;
  className?: string;
}

const INK_SOFT = "#2b1958";
const PLUM_DARK = "#361f70";
const BLUSH = "#ff85b3";
const EYE_DEEP = "#180f36";
const EYE_MID = "#342073";
const EYE_BOUNCE = "#c4b5fd";
const EYE_AQUA = "#7dd3fc";

function MochiEyes3D({ expression, uid }: { expression: MochiExpression; uid: string }) {
  if (expression === "sleepy") {
    return (
      <g className="mochi-eyes">
        <path
          d="M 38.5 40.5 Q 45.2 45 52 40.5"
          stroke={INK_SOFT}
          strokeWidth="2.5"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M 68 40.5 Q 74.8 45 81.5 40.5"
          stroke={INK_SOFT}
          strokeWidth="2.5"
          strokeLinecap="round"
          fill="none"
        />
      </g>
    );
  }

  if (expression === "hydrate") {
    return (
      <g className="mochi-eyes">
        <path
          d="M 38.5 41.2 Q 45.2 34.5 52 41.2"
          stroke={INK_SOFT}
          strokeWidth="2.7"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M 68 41.2 Q 74.8 34.5 81.5 41.2"
          stroke={INK_SOFT}
          strokeWidth="2.7"
          strokeLinecap="round"
          fill="none"
        />
      </g>
    );
  }

  const isWide = expression === "alert" || expression === "surprised";
  const eyeRx = isWide ? 6.9 : 6.4;
  const eyeRy = isWide ? 8.1 : expression === "focus" ? 6.4 : 7.5;

  const renderEye = (cx: number) => (
    <g key={cx}>
      {/* Subtle 3D orbital socket ambient occlusion */}
      <ellipse cx={cx} cy="40.8" rx={eyeRx + 1.2} ry={eyeRy + 1} fill="#4c2db3" opacity="0.22" />
      {/* Glossy marble eye dome */}
      <ellipse cx={cx} cy="39.8" rx={eyeRx} ry={eyeRy} fill={`url(#${uid}-eye-dome)`} />
      {/* Lower luminous anime iris bounce crescent */}
      <path
        d={`M ${cx - eyeRx * 0.62} ${41.6} Q ${cx} ${45.6} ${cx + eyeRx * 0.62} ${41.6} Q ${cx} ${43.2} ${cx - eyeRx * 0.62} ${41.6} Z`}
        fill={`url(#${uid}-eye-glow)`}
        opacity="0.92"
      />
      {/* Deep inner pupil */}
      <ellipse cx={cx} cy="39.5" rx={eyeRx * 0.44} ry={eyeRy * 0.46} fill={EYE_DEEP} />
      {/* Curved top-eyelid lash rim for 3D depth */}
      <path
        d={`M ${cx - eyeRx - 0.6} ${36.8} Q ${cx} ${31.4} ${cx + eyeRx + 0.6} ${36.8}`}
        stroke={INK_SOFT}
        strokeWidth="2.1"
        strokeLinecap="round"
        fill="none"
      />
      {expression === "celebrate" ? (
        <path
          d={`M ${cx} 34.4 L ${cx + 1.5} 38 L ${cx + 5} 39.4 L ${cx + 1.5} 40.8 L ${cx} 44.4 L ${cx - 1.5} 40.8 L ${cx - 5} 39.4 L ${cx - 1.5} 38 Z`}
          fill="#fef08a"
        />
      ) : (
        <>
          {/* Curved studio softbox specular highlight */}
          <ellipse
            cx={cx - 2.1}
            cy="36.2"
            rx="2.5"
            ry="2.1"
            transform={`rotate(-18 ${cx - 2.1} 36.2)`}
            fill="#ffffff"
          />
          <circle cx={cx + 2.4} cy="42.4" r="1.25" fill="#ffffff" opacity="0.9" />
          <circle cx={cx - 2.8} cy="40.5" r="0.7" fill={EYE_AQUA} opacity="0.85" />
        </>
      )}
    </g>
  );

  return (
    <g className="mochi-eyes">
      {renderEye(45.2)}
      {renderEye(74.8)}

      {expression === "care" && (
        <>
          <path
            d="M 38.5 31.2 Q 44.5 29 50.2 31.8"
            stroke={PLUM_DARK}
            strokeWidth="2.1"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 81.5 31.2 Q 75.5 29 69.8 31.8"
            stroke={PLUM_DARK}
            strokeWidth="2.1"
            strokeLinecap="round"
            fill="none"
          />
        </>
      )}
      {expression === "focus" && (
        <>
          <path
            d="M 39 31.2 L 50.8 33.4"
            stroke={PLUM_DARK}
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M 81 31.2 L 69.2 33.4"
            stroke={PLUM_DARK}
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </>
      )}
    </g>
  );
}

function MochiMouth3D({ expression, talking }: { expression: MochiExpression; talking: boolean }) {
  if (expression === "sleepy") {
    return (
      <ellipse
        cx="60"
        cy="50.8"
        rx="2.1"
        ry="1.6"
        fill="#f472b6"
        stroke={INK_SOFT}
        strokeWidth="1.2"
      />
    );
  }

  if (expression === "surprised") {
    return (
      <g>
        <ellipse
          cx="60"
          cy="51.2"
          rx="3.3"
          ry="3.8"
          fill="#831843"
          stroke={INK_SOFT}
          strokeWidth="1.6"
        />
        <ellipse cx="60" cy="52.6" rx="2" ry="1.4" fill={BLUSH} />
      </g>
    );
  }

  return (
    <g>
      <path
        d="M 53.2 49 Q 56.6 52.8 60 49.5 Q 63.4 52.8 66.8 49"
        stroke={INK_SOFT}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {(talking || expression === "talking" || expression === "celebrate") && (
        <g className="mochi-mouth-open">
          <ellipse
            cx="60"
            cy="52.4"
            rx="3.9"
            ry="3.2"
            fill="#831843"
            stroke={INK_SOFT}
            strokeWidth="1.5"
          />
          <ellipse cx="60" cy="53.6" rx="2.4" ry="1.4" fill={BLUSH} />
        </g>
      )}
    </g>
  );
}

function MochiProps3D({ expression, uid }: { expression: MochiExpression; uid: string }) {
  if (expression === "hydrate") {
    return (
      <g className="mochi-prop-float">
        <path d="M 98 63 L 102.5 50.5" stroke="#10b981" strokeWidth="2.4" strokeLinecap="round" />
        <path
          d="M 91.5 64 L 105.5 64 L 103.5 82 Q 98.5 84.5 93.5 82 Z"
          fill={`url(#${uid}-glass)`}
          stroke={INK_SOFT}
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M 92.8 71 Q 98.5 69.2 104.2 71 L 103 81 Q 98.5 83.2 94 81 Z"
          fill={`url(#${uid}-water)`}
        />
        <ellipse cx="98.5" cy="71" rx="5.5" ry="1.4" fill="#bae6fd" opacity="0.85" />
        <path
          d="M 95.2 66.5 L 96 79.5"
          stroke="#ffffff"
          strokeWidth="1.4"
          strokeLinecap="round"
          opacity="0.7"
        />
        <path
          d="M 110 53.5 C 110 53.5 114.2 58.8 114.2 61.6 A 4.2 4.2 0 1 1 105.8 61.6 C 105.8 58.8 110 53.5 110 53.5 Z"
          fill={`url(#${uid}-water)`}
          stroke={INK_SOFT}
          strokeWidth="1.4"
        />
        <circle cx="108.4" cy="60.4" r="1.2" fill="#ffffff" />
      </g>
    );
  }

  if (expression === "care") {
    return (
      <g className="mochi-prop-float">
        <path
          d="M 102 32.5 C 102 28.8 107.2 27.6 109 30.9 C 110.8 27.6 116 28.8 116 32.5 C 116 37.2 109 41.2 109 41.2 C 109 41.2 102 37.2 102 32.5 Z"
          fill={`url(#${uid}-heart)`}
          stroke={INK_SOFT}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <ellipse
          cx="106.2"
          cy="31.8"
          rx="1.6"
          ry="1"
          transform="rotate(-24 106.2 31.8)"
          fill="#ffffff"
          opacity="0.85"
        />
      </g>
    );
  }

  if (expression === "alert") {
    return (
      <g className="mochi-prop-float">
        <circle
          cx="106"
          cy="23.5"
          r="10"
          fill={`url(#${uid}-alert)`}
          stroke={INK_SOFT}
          strokeWidth="1.7"
        />
        <path d="M 106 18.2 L 106 25" stroke="#92400e" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="106" cy="28.8" r="1.5" fill="#92400e" />
        <ellipse
          cx="102.5"
          cy="18.2"
          rx="2.3"
          ry="1.3"
          transform="rotate(-30 102.5 18.2)"
          fill="#ffffff"
          opacity="0.7"
        />
      </g>
    );
  }

  if (expression === "celebrate") {
    return (
      <g>
        <path
          className="mochi-sparkle-1"
          d="M 17 21 L 19.5 26.5 L 25 29 L 19.5 31.5 L 17 37 L 14.5 31.5 L 9 29 L 14.5 26.5 Z"
          fill="#fde047"
          stroke={INK_SOFT}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path
          className="mochi-sparkle-2"
          d="M 106 16 L 108 20.5 L 112.5 22.5 L 108 24.5 L 106 29 L 104 24.5 L 99.5 22.5 L 104 20.5 Z"
          fill="#6ee7b7"
          stroke={INK_SOFT}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </g>
    );
  }

  if (expression === "sleepy") {
    return (
      <g fontFamily="var(--font-display)" fontWeight="800" fill="#a78bfa">
        <text
          className="mochi-zzz-1"
          x="95"
          y="29"
          fontSize="12"
          stroke="#ffffff"
          strokeWidth="0.7"
        >
          z
        </text>
        <text
          className="mochi-zzz-2"
          x="104"
          y="18"
          fontSize="15"
          stroke="#ffffff"
          strokeWidth="0.7"
        >
          Z
        </text>
      </g>
    );
  }

  if (expression === "focus") {
    return (
      <g className="mochi-sparkle-1">
        <path
          d="M 106 22 L 108 26.2 L 112.2 28.2 L 108 30.2 L 106 34.4 L 104 30.2 L 99.8 28.2 L 104 26.2 Z"
          fill="#6ee7b7"
          stroke={INK_SOFT}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </g>
    );
  }

  return null;
}

function MochiLaptop3D({ agentState, uid }: { agentState: MochiAgentState; uid: string }) {
  if (agentState === "idle") return null;
  const isWaiting = agentState === "waiting";

  return (
    <g className="mochi-laptop-group">
      {/* Soft cyan/violet screen glow cast upward onto Mochi */}
      <ellipse
        className="mochi-laptop-glow"
        cx="60"
        cy="77"
        rx="28"
        ry="12"
        fill={`url(#${uid}-screen-glow)`}
      />

      {/* 3D Mini Laptop Chassis (front-facing lid + metallic base) */}
      <g>
        <path
          d="M 33 102.5 L 87 102.5 Q 91 102.5 89.5 105.5 Q 88.5 107.2 84.5 107.2 L 35.5 107.2 Q 31.5 107.2 30.5 105.5 Q 29 102.5 33 102.5 Z"
          fill={`url(#${uid}-laptop-base)`}
          stroke={INK_SOFT}
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M 37.5 76.5 Q 38 73.5 41.5 73.5 L 78.5 73.5 Q 82 73.5 82.5 76.5 L 85.2 102.5 L 34.8 102.5 Z"
          fill={`url(#${uid}-laptop-lid)`}
          stroke={INK_SOFT}
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path
          d="M 41.5 75.2 L 78.5 75.2"
          stroke="#c4b5fd"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity="0.55"
        />
        {/* Glowing TrackerDo mini-mark on the laptop lid */}
        <rect
          x="53.5"
          y="81.5"
          width="13"
          height="13"
          rx="3.4"
          fill={isWaiting ? "#7c5cff" : "#6647f0"}
          stroke="#a78bfa"
          strokeWidth="0.9"
        />
        <path d="M 56.4 86.2 H 59.2" stroke="#6ee7b7" strokeWidth="1.5" strokeLinecap="round" />
        <path
          d="M 56.4 89.4 L 58.5 91.5 L 63.6 85.6"
          stroke="#ffffff"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Status LED strip on base */}
        <rect
          x="55"
          y="104.2"
          width="10"
          height="1.5"
          rx="0.75"
          fill={isWaiting ? "#fbbf24" : "#38bdf8"}
        />
      </g>

      {/* Cute chubby paws tapping along the laptop sides */}
      <g className={isWaiting ? "" : "mochi-type-l"}>
        <ellipse
          cx="33.5"
          cy="87.5"
          rx="6.3"
          ry="5.2"
          transform="rotate(-18 33.5 87.5)"
          fill={`url(#${uid}-cream)`}
          stroke={INK_SOFT}
          strokeWidth="1.85"
        />
        <ellipse cx="32.2" cy="85.8" rx="2.1" ry="1.1" fill="#ffffff" opacity="0.82" />
        <circle cx="33.2" cy="88.6" r="1.05" fill={BLUSH} opacity="0.75" />
      </g>
      <g className={isWaiting ? "" : "mochi-type-r"}>
        <ellipse
          cx="86.5"
          cy="87.5"
          rx="6.3"
          ry="5.2"
          transform="rotate(18 86.5 87.5)"
          fill={`url(#${uid}-cream)`}
          stroke={INK_SOFT}
          strokeWidth="1.85"
        />
        <ellipse cx="85.2" cy="85.8" rx="2.1" ry="1.1" fill="#ffffff" opacity="0.82" />
        <circle cx="86.8" cy="88.6" r="1.05" fill={BLUSH} opacity="0.75" />
      </g>

      {isWaiting ? (
        <g className="mochi-wait-badge">
          <rect
            x="3"
            y="21"
            width="23"
            height="16"
            rx="8"
            fill="#6647f0"
            stroke={INK_SOFT}
            strokeWidth="1.5"
          />
          <circle cx="9.8" cy="29" r="1.6" fill="#ffffff" />
          <circle cx="14.5" cy="29" r="1.6" fill="#6ee7b7" />
          <circle cx="19.2" cy="29" r="1.6" fill="#ffffff" />
        </g>
      ) : (
        <g fontFamily="var(--font-mono)" fontWeight="800">
          <text
            className="mochi-code-1"
            x="4"
            y="34"
            fontSize="10.5"
            fill="#38bdf8"
            stroke={INK_SOFT}
            strokeWidth="0.45"
          >
            &lt;/&gt;
          </text>
          <circle
            className="mochi-code-2"
            cx="17"
            cy="22"
            r="2.7"
            fill="#6ee7b7"
            stroke={INK_SOFT}
            strokeWidth="0.9"
          />
        </g>
      )}
    </g>
  );
}

function MochiSantaHat3D({ uid }: { uid: string }) {
  return (
    <g className="mochi-santa-hat">
      {/* Plush crimson Santa cap body curving jauntily between the ears */}
      <path
        d="M 38.5 16.5 C 42.5 -1.5, 65 -6.5, 79 4.5 C 85 9.2, 87.5 13.5, 86 17.5 C 80 15.5, 77 12.2, 71 10.8 C 74 13.8, 76.5 16.5, 77.5 18.2 Z"
        fill={`url(#${uid}-santa-red)`}
        stroke={INK_SOFT}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      {/* Soft top-left velvet highlight on red cap */}
      <path
        d="M 45.5 11 C 50 1.5, 62 -1.2, 71.5 3.5"
        stroke="#fecaca"
        strokeWidth="2.1"
        strokeLinecap="round"
        opacity="0.55"
        fill="none"
      />
      {/* Fluffy scalloped cream-white fur brim */}
      <path
        d="M 35.5 18.2 Q 37.5 13.5 43.5 14.5 Q 50 12.2 58 13.5 Q 66.5 12.2 73 14.8 Q 79.5 14.2 81.5 18.5 Q 79.5 22.8 73 21.8 Q 66 23.2 58 21.8 Q 49.5 23.2 43 21.5 Q 36.5 22.5 35.5 18.2 Z"
        fill={`url(#${uid}-cream)`}
        stroke={INK_SOFT}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <ellipse cx="52" cy="16.4" rx="8.5" ry="1.8" fill="#ffffff" opacity="0.82" />
      {/* Bouncy dangling white pom-pom */}
      <g className="mochi-santa-pom">
        <circle
          cx="86.8"
          cy="17.8"
          r="5.6"
          fill={`url(#${uid}-cream)`}
          stroke={INK_SOFT}
          strokeWidth="1.75"
        />
        <ellipse cx="85" cy="15.7" rx="2.1" ry="1.2" fill="#ffffff" opacity="0.88" />
      </g>
    </g>
  );
}

export const MochiCatSvg = memo(function MochiCatSvg({
  expression = "happy",
  activity = "idle",
  talking = false,
  listening = false,
  agentState = "idle",
  santaHat = false,
  className = "",
}: MochiCatSvgProps) {
  const rawId = useId();
  const uid = rawId.replace(/:/g, "");
  const hasLaptop = agentState !== "idle" && activity !== "carried" && activity !== "walk";
  const isCheering = (expression === "celebrate" || activity === "cheer") && !hasLaptop;
  const isCarried = activity === "carried";

  return (
    <svg
      viewBox="0 0 120 118"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`mochi-svg select-none overflow-visible ${className}`}
      data-mochi-activity={activity}
      data-mochi-expression={expression}
      data-mochi-talking={talking ? "true" : "false"}
      data-mochi-listening={listening ? "true" : "false"}
      data-mochi-agent={hasLaptop ? agentState : "idle"}
    >
      <defs>
        {/* 3D soft studio contact + ambient floor shadow */}
        <radialGradient id={`${uid}-floor`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#1b103a" stopOpacity="0.42" />
          <stop offset="55%" stopColor="#261752" stopOpacity="0.2" />
          <stop offset="100%" stopColor="#261752" stopOpacity="0" />
        </radialGradient>

        {/* Sculpted 3-point lit purple plush fur (key top-left, core shadow, warm bounce rim) */}
        <radialGradient id={`${uid}-fur-body`} cx="35%" cy="28%" r="72%" fx="30%" fy="22%">
          <stop offset="0%" stopColor="#bca8ff" />
          <stop offset="28%" stopColor="#8d72ff" />
          <stop offset="68%" stopColor="#6a48e8" />
          <stop offset="92%" stopColor="#4829a8" />
          <stop offset="100%" stopColor="#6346cc" />
        </radialGradient>

        <radialGradient id={`${uid}-fur-head`} cx="34%" cy="25%" r="74%" fx="28%" fy="20%">
          <stop offset="0%" stopColor="#cbbcff" />
          <stop offset="26%" stopColor="#9277ff" />
          <stop offset="66%" stopColor="#6f4ef0" />
          <stop offset="91%" stopColor="#4b2cb2" />
          <stop offset="100%" stopColor="#6b4fe0" />
        </radialGradient>

        <linearGradient id={`${uid}-fur-tail`} x1="15%" y1="10%" x2="88%" y2="90%">
          <stop offset="0%" stopColor="#a78eff" />
          <stop offset="55%" stopColor="#7252f0" />
          <stop offset="100%" stopColor="#4628a6" />
        </linearGradient>

        {/* Cream white 3D plush belly, cheeks & bean paws */}
        <radialGradient id={`${uid}-cream`} cx="38%" cy="30%" r="70%" fx="32%" fy="24%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="58%" stopColor="#f6f1ff" />
          <stop offset="88%" stopColor="#dfd4fa" />
          <stop offset="100%" stopColor="#cec0f2" />
        </radialGradient>

        {/* Deep plum sculpted tabby markings */}
        <linearGradient id={`${uid}-plum`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#4c3094" />
          <stop offset="100%" stopColor="#2a165e" />
        </linearGradient>

        {/* Inner ear warm subsurface scattering pink */}
        <radialGradient id={`${uid}-ear-inner`} cx="50%" cy="62%" r="65%">
          <stop offset="0%" stopColor="#ffd6ec" />
          <stop offset="65%" stopColor="#f3a6d8" />
          <stop offset="100%" stopColor="#c472b2" />
        </radialGradient>

        {/* Feathered anime blush glow */}
        <radialGradient id={`${uid}-blush`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ff7eb3" stopOpacity="0.82" />
          <stop offset="60%" stopColor="#ff8ec0" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#ff8ec0" stopOpacity="0" />
        </radialGradient>

        {/* Glossy 3D marble anime eye dome */}
        <radialGradient id={`${uid}-eye-dome`} cx="45%" cy="32%" r="68%">
          <stop offset="0%" stopColor="#3c2685" />
          <stop offset="48%" stopColor={EYE_MID} />
          <stop offset="88%" stopColor={EYE_DEEP} />
          <stop offset="100%" stopColor="#0f0924" />
        </radialGradient>

        <linearGradient id={`${uid}-eye-glow`} x1="50%" y1="0%" x2="50%" y2="100%">
          <stop offset="0%" stopColor={EYE_BOUNCE} />
          <stop offset="100%" stopColor={EYE_AQUA} />
        </linearGradient>

        {/* 3D Collar & Mint Enamel Bell */}
        <linearGradient id={`${uid}-collar`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#36305c" />
          <stop offset="55%" stopColor="#1c1836" />
          <stop offset="100%" stopColor="#0e0b1f" />
        </linearGradient>

        <radialGradient id={`${uid}-mint-bell`} cx="34%" cy="28%" r="68%">
          <stop offset="0%" stopColor="#d1fae5" />
          <stop offset="35%" stopColor="#6ee7b7" />
          <stop offset="78%" stopColor="#10b981" />
          <stop offset="100%" stopColor="#047857" />
        </radialGradient>

        {/* 3D specular rim light sheen */}
        <linearGradient id={`${uid}-rim`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.62" />
          <stop offset="45%" stopColor="#e9ddff" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#c4b5fd" stopOpacity="0.46" />
        </linearGradient>

        {/* Props 3D gradients */}
        <linearGradient id={`${uid}-glass`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#f0f9ff" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#bae6fd" stopOpacity="0.8" />
        </linearGradient>
        <radialGradient id={`${uid}-water`} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#7dd3fc" />
          <stop offset="65%" stopColor="#0ea5e9" />
          <stop offset="100%" stopColor="#0369a1" />
        </radialGradient>
        <radialGradient id={`${uid}-heart`} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#fbcfe8" />
          <stop offset="45%" stopColor="#f472b6" />
          <stop offset="100%" stopColor="#be185d" />
        </radialGradient>
        <radialGradient id={`${uid}-alert`} cx="35%" cy="28%" r="70%">
          <stop offset="0%" stopColor="#fef9c3" />
          <stop offset="65%" stopColor="#fde047" />
          <stop offset="100%" stopColor="#f59e0b" />
        </radialGradient>
        {/* 3D Mini Laptop & Screen Glow */}
        <linearGradient id={`${uid}-laptop-lid`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#3b3663" />
          <stop offset="50%" stopColor="#221e3f" />
          <stop offset="100%" stopColor="#151229" />
        </linearGradient>
        <linearGradient id={`${uid}-laptop-base`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#9ca3c9" />
          <stop offset="100%" stopColor="#5a5f82" />
        </linearGradient>
        <radialGradient id={`${uid}-screen-glow`} cx="50%" cy="60%" r="55%">
          <stop
            offset="0%"
            stopColor={agentState === "waiting" ? "#a78bfa" : "#38bdf8"}
            stopOpacity="0.72"
          />
          <stop offset="60%" stopColor="#6ee7b7" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
        </radialGradient>
        {/* Festive Christmas Santa Cap Velvet */}
        <radialGradient id={`${uid}-santa-red`} cx="32%" cy="26%" r="75%">
          <stop offset="0%" stopColor="#f87171" />
          <stop offset="40%" stopColor="#dc2626" />
          <stop offset="85%" stopColor="#991b1b" />
          <stop offset="100%" stopColor="#7f1d1d" />
        </radialGradient>
      </defs>

      {/* Dynamic 3D ground shadow (shrinks & softens when hopping or carried) */}
      <ellipse
        className="mochi-ground-shadow"
        cx="60"
        cy="109"
        rx="38"
        ry="8"
        fill={`url(#${uid}-floor)`}
      />

      {/* Sculpted 3D striped plush tail (behind body, staggered follow-through) */}
      <g className="mochi-tail">
        <path
          d="M 31 86 C 11 84 6 62 15.5 50.5 C 21 44 29 49 26.5 57 C 23.5 64 25.5 71 33.5 74 Z"
          fill={`url(#${uid}-fur-tail)`}
          stroke={INK_SOFT}
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Specular highlight ribbon along tail outer curve */}
        <path
          d="M 14.5 69 C 11.5 61 13 54 17 50.5"
          stroke="#e5dcff"
          strokeWidth="2.2"
          strokeLinecap="round"
          opacity="0.55"
        />
        {/* Deep plum 3D banded rings */}
        <path
          d="M 13.5 72 Q 19 71 23.5 74.5"
          stroke={`url(#${uid}-plum)`}
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <path
          d="M 12.8 61.5 Q 18.5 60.5 23.5 63.8"
          stroke={`url(#${uid}-plum)`}
          strokeWidth="3.3"
          strokeLinecap="round"
        />
        {/* Fluffy cream tail tip */}
        <path
          d="M 15.2 52.5 C 19.5 46.5 26.5 48.5 26 55 C 21.5 56.5 17.8 55.5 15.2 52.5 Z"
          fill={`url(#${uid}-cream)`}
        />
      </g>

      {/* Main 3D sculpted chubby mochi body */}
      <g className="mochi-body-bob">
        {/* Back spherical cream paws */}
        <g className="mochi-paw-bl">
          <ellipse
            cx="39.5"
            cy={isCarried ? 103.5 : 100}
            rx="9"
            ry="6.8"
            fill={`url(#${uid}-cream)`}
            stroke={INK_SOFT}
            strokeWidth="2"
          />
          <ellipse
            cx="37"
            cy={isCarried ? 101 : 97.6}
            rx="3.2"
            ry="1.6"
            fill="#ffffff"
            opacity="0.7"
          />
          <path
            d={`M 37 ${isCarried ? 106.5 : 103} L 37 ${isCarried ? 103.5 : 100} M 41.2 ${isCarried ? 106.8 : 103.3} L 41.2 ${isCarried ? 103.8 : 100.3}`}
            stroke={PLUM_DARK}
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.45"
          />
        </g>
        <g className="mochi-paw-br">
          <ellipse
            cx="80.5"
            cy={isCarried ? 103.5 : 100}
            rx="9"
            ry="6.8"
            fill={`url(#${uid}-cream)`}
            stroke={INK_SOFT}
            strokeWidth="2"
          />
          <ellipse
            cx="78"
            cy={isCarried ? 101 : 97.6}
            rx="3.2"
            ry="1.6"
            fill="#ffffff"
            opacity="0.7"
          />
          <path
            d={`M 78.8 ${isCarried ? 106.8 : 103.3} L 78.8 ${isCarried ? 103.8 : 100.3} M 83 ${isCarried ? 106.5 : 103} L 83 ${isCarried ? 103.5 : 100}`}
            stroke={PLUM_DARK}
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.45"
          />
        </g>

        {/* Plump volumetric pear-shaped 3D torso */}
        <path
          d="M 25.5 78.5 C 23.5 55.5 37.5 47.5 60 47.5 C 82.5 47.5 96.5 55.5 94.5 78.5 C 93 96 79.5 102.5 60 102.5 C 40.5 102.5 27 96 25.5 78.5 Z"
          fill={`url(#${uid}-fur-body)`}
          stroke={INK_SOFT}
          strokeWidth="2.1"
        />

        {/* Fresnel studio rim highlight hugging right & left torso curve */}
        <path
          d="M 28.5 76 C 27.5 58 39 50.5 60 50.5 C 81 50.5 92.5 58 91.5 76"
          stroke={`url(#${uid}-rim)`}
          strokeWidth="2.2"
          strokeLinecap="round"
          fill="none"
        />

        {/* Deep plum 3D side tabby stripes */}
        <path
          d="M 28 69.5 Q 34.5 70.5 38 73.5"
          stroke={`url(#${uid}-plum)`}
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path
          d="M 27.5 78.5 Q 34 79 37.2 81.5"
          stroke={`url(#${uid}-plum)`}
          strokeWidth="3.2"
          strokeLinecap="round"
        />
        <path
          d="M 92 69.5 Q 85.5 70.5 82 73.5"
          stroke={`url(#${uid}-plum)`}
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path
          d="M 92.5 78.5 Q 86 79 82.8 81.5"
          stroke={`url(#${uid}-plum)`}
          strokeWidth="3.2"
          strokeLinecap="round"
        />

        {/* Sculpted cream white 3D chubby belly */}
        <ellipse cx="60" cy="81.5" rx="21.5" ry="16.8" fill={`url(#${uid}-cream)`} />
        {/* Soft glossy highlight on upper-left plush belly */}
        <ellipse
          cx="52.5"
          cy="73.5"
          rx="8.5"
          ry="4.2"
          transform="rotate(-14 52.5 73.5)"
          fill="#ffffff"
          opacity="0.72"
        />

        {/* Ambient occlusion contact shadow cast by head & collar onto upper belly */}
        <ellipse cx="60" cy="63.5" rx="22" ry="7.2" fill="#2c1966" opacity="0.28" />

        {/* 3D Curved Collar + Enamel Mint TrackerDo Bell */}
        <path
          d="M 40.5 57 Q 60 65.5 79.5 57"
          stroke={`url(#${uid}-collar)`}
          strokeWidth="5"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M 44 58.2 Q 60 64.5 76 58.2"
          stroke="#7c73b8"
          strokeWidth="1"
          strokeLinecap="round"
          opacity="0.45"
          fill="none"
        />

        {/* Bell cast shadow on cream belly */}
        <ellipse cx="60.5" cy="69.6" rx="5.2" ry="2.2" fill="#2c1966" opacity="0.24" />
        <g className="mochi-bell">
          <circle
            cx="60"
            cy="64.5"
            r="6"
            fill={`url(#${uid}-mint-bell)`}
            stroke={INK_SOFT}
            strokeWidth="1.8"
          />
          <path
            d="M 57.5 64.5 L 59.3 66.3 L 62.7 62.8"
            stroke="#064e3b"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Spherical glossy specular shine on enamel bell */}
          <ellipse
            cx="57.6"
            cy="61.6"
            rx="2.1"
            ry="1.2"
            transform="rotate(-26 57.6 61.6)"
            fill="#ffffff"
            opacity="0.88"
          />
        </g>

        {/* Front sculpted 3D cream paws (raised for cheer, hidden under laptop when typing, dangling when carried) */}
        {isCheering ? (
          <>
            <ellipse
              cx="33"
              cy="67"
              rx="7.6"
              ry="6.3"
              transform="rotate(-28 33 67)"
              fill={`url(#${uid}-cream)`}
              stroke={INK_SOFT}
              strokeWidth="2"
            />
            <ellipse cx="31.5" cy="64.8" rx="2.6" ry="1.3" fill="#ffffff" opacity="0.78" />
            <ellipse
              cx="87"
              cy="67"
              rx="7.6"
              ry="6.3"
              transform="rotate(28 87 67)"
              fill={`url(#${uid}-cream)`}
              stroke={INK_SOFT}
              strokeWidth="2"
            />
            <ellipse cx="85.5" cy="64.8" rx="2.6" ry="1.3" fill="#ffffff" opacity="0.78" />
          </>
        ) : !hasLaptop ? (
          <>
            <g className="mochi-paw-fl">
              <ellipse
                cx="47"
                cy={isCarried ? 100.5 : 98}
                rx="7.8"
                ry="6.3"
                fill={`url(#${uid}-cream)`}
                stroke={INK_SOFT}
                strokeWidth="2"
              />
              <ellipse
                cx="44.8"
                cy={isCarried ? 98.2 : 95.6}
                rx="2.8"
                ry="1.4"
                fill="#ffffff"
                opacity="0.8"
              />
              <circle cx="45" cy={isCarried ? 101 : 98.5} r="1.2" fill={BLUSH} opacity="0.7" />
              <circle cx="49" cy={isCarried ? 101 : 98.5} r="1.2" fill={BLUSH} opacity="0.7" />
            </g>
            <g className="mochi-paw-fr">
              <ellipse
                cx="73"
                cy={isCarried ? 100.5 : 98}
                rx="7.8"
                ry="6.3"
                fill={`url(#${uid}-cream)`}
                stroke={INK_SOFT}
                strokeWidth="2"
              />
              <ellipse
                cx="70.8"
                cy={isCarried ? 98.2 : 95.6}
                rx="2.8"
                ry="1.4"
                fill="#ffffff"
                opacity="0.8"
              />
              <circle cx="71" cy={isCarried ? 101 : 98.5} r="1.2" fill={BLUSH} opacity="0.7" />
              <circle cx="75" cy={isCarried ? 101 : 98.5} r="1.2" fill={BLUSH} opacity="0.7" />
            </g>
          </>
        ) : null}

        {/* Sculpted 3D chubby anime head (with 2.5D parallax face layer) */}
        <g className="mochi-head">
          {/* Left 3D ear */}
          <g className="mochi-ear-l">
            <path
              d="M 28.5 28 L 22 8 Q 22.8 5.8 25.6 6.8 L 45 16.5 Z"
              fill={`url(#${uid}-fur-head)`}
              stroke={INK_SOFT}
              strokeWidth="2.1"
              strokeLinejoin="round"
            />
            <path d="M 25 15 L 23.2 8.5 Q 23.7 7 25.6 7.8 L 32 10.8 Z" fill={`url(#${uid}-plum)`} />
            <path d="M 29.8 24.2 L 26.8 13.8 L 38.8 19 Z" fill={`url(#${uid}-ear-inner)`} />
          </g>

          {/* Right 3D ear */}
          <g className="mochi-ear-r">
            <path
              d="M 91.5 28 L 98 8 Q 97.2 5.8 94.4 6.8 L 75 16.5 Z"
              fill={`url(#${uid}-fur-head)`}
              stroke={INK_SOFT}
              strokeWidth="2.1"
              strokeLinejoin="round"
            />
            <path d="M 95 15 L 96.8 8.5 Q 96.3 7 94.4 7.8 L 88 10.8 Z" fill={`url(#${uid}-plum)`} />
            <path d="M 90.2 24.2 L 93.2 13.8 L 81.2 19 Z" fill={`url(#${uid}-ear-inner)`} />
          </g>

          {/* Plump 3D rounded mochi head sphere */}
          <path
            d="M 23.5 40.5 C 22 21.5 37.5 13.8 60 13.8 C 82.5 13.8 98 21.5 96.5 40.5 C 95.5 54.5 81.5 61.5 60 61.5 C 38.5 61.5 24.5 54.5 23.5 40.5 Z"
            fill={`url(#${uid}-fur-head)`}
            stroke={INK_SOFT}
            strokeWidth="2.1"
          />

          {/* Top-left glossy 3D studio key-light dome highlight */}
          <ellipse
            cx="46"
            cy="21.5"
            rx="17"
            ry="5.8"
            transform="rotate(-8 46 21.5)"
            fill="#ffffff"
            opacity="0.28"
          />

          {/* Subtle Fresnel rim bounce on lower-right cheek */}
          <path
            d="M 26.5 41 C 26 24 39.5 16.5 60 16.5 C 80.5 16.5 94 24 93.5 41"
            stroke={`url(#${uid}-rim)`}
            strokeWidth="2"
            strokeLinecap="round"
            fill="none"
          />

          {/* Cream white sculpted lower cheeks & fluffy muzzle */}
          <path
            d="M 27.5 46 C 31.2 55.5 43.8 60.2 60 60.2 C 76.2 60.2 88.8 55.5 92.5 46 C 85.8 49 77.5 46.8 71.2 45 C 66.2 43.5 63 43 60 43.8 C 57 43 53.8 43.5 48.8 45 C 42.5 46.8 34.2 49 27.5 46 Z"
            fill={`url(#${uid}-cream)`}
          />

          {/* Forehead 3-stripe sculpted deep plum tabby marks */}
          <path
            d="M 60 15.6 L 60 25"
            stroke={`url(#${uid}-plum)`}
            strokeWidth="3.6"
            strokeLinecap="round"
          />
          <path
            d="M 52.2 16.8 L 54 23.8"
            stroke={`url(#${uid}-plum)`}
            strokeWidth="3.1"
            strokeLinecap="round"
          />
          <path
            d="M 67.8 16.8 L 66 23.8"
            stroke={`url(#${uid}-plum)`}
            strokeWidth="3.1"
            strokeLinecap="round"
          />

          {/* Cheek tabby stripes */}
          <path
            d="M 25.2 38.2 L 31.6 39.8"
            stroke={`url(#${uid}-plum)`}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M 25.8 43.8 L 31.5 44.6"
            stroke={`url(#${uid}-plum)`}
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M 94.8 38.2 L 88.4 39.8"
            stroke={`url(#${uid}-plum)`}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M 94.2 43.8 L 88.5 44.6"
            stroke={`url(#${uid}-plum)`}
            strokeWidth="2.2"
            strokeLinecap="round"
          />

          {/* 2.5D parallax face group (shifts subtly ahead of head turn for 3D depth) */}
          <g className="mochi-face-parallax">
            {/* Soft feathered rosy 3D cheek blushes */}
            <ellipse cx="35.5" cy="47.2" rx="7.2" ry="4.3" fill={`url(#${uid}-blush)`} />
            <ellipse cx="84.5" cy="47.2" rx="7.2" ry="4.3" fill={`url(#${uid}-blush)`} />

            {/* Glossy 3D anime eyes */}
            <MochiEyes3D expression={expression} uid={uid} />

            {/* Sculpted cute pink button nose with tiny highlight */}
            <path
              d="M 57.5 45.2 Q 60 44.5 62.5 45.2 L 60 47.8 Z"
              fill="#f472b6"
              stroke={INK_SOFT}
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <circle cx="59.2" cy="45.6" r="0.65" fill="#ffffff" opacity="0.9" />

            {/* Expressive animated anime mouth */}
            <MochiMouth3D expression={expression} talking={talking} />
          </g>

          {listening && (
            <g className="mochi-headphones">
              <path
                d="M 24.5 40 C 24.5 13, 95.5 13, 95.5 40"
                stroke="#1c202c"
                strokeWidth="4.2"
                strokeLinecap="round"
                fill="none"
              />
              <path
                d="M 25.5 39 C 25.5 15, 94.5 15, 94.5 39"
                stroke="#10b981"
                strokeWidth="1.4"
                strokeLinecap="round"
                fill="none"
                opacity="0.85"
              />
              <rect
                x="18.5"
                y="34.5"
                width="9"
                height="15.5"
                rx="4.5"
                fill="#1c202c"
                stroke={INK_SOFT}
                strokeWidth="1.4"
              />
              <rect x="21" y="37.5" width="3.5" height="9.5" rx="1.75" fill="#34d399" />
              <rect
                x="92.5"
                y="34.5"
                width="9"
                height="15.5"
                rx="4.5"
                fill="#1c202c"
                stroke={INK_SOFT}
                strokeWidth="1.4"
              />
              <rect x="95.5" y="37.5" width="3.5" height="9.5" rx="1.75" fill="#34d399" />
            </g>
          )}

          {santaHat && <MochiSantaHat3D uid={uid} />}
        </g>

        {hasLaptop && <MochiLaptop3D agentState={agentState} uid={uid} />}
      </g>

      {/* Contextual 3D mini-props */}
      <MochiProps3D expression={expression} uid={uid} />
    </svg>
  );
});

export function MochiMiniAvatar({
  sleeping = false,
  santaHat = false,
  className = "h-5 w-5",
}: {
  sleeping?: boolean;
  santaHat?: boolean;
  className?: string;
}) {
  const rawId = useId();
  const uid = rawId.replace(/:/g, "");

  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`shrink-0 overflow-visible ${className}`}
    >
      <defs>
        <radialGradient id={`${uid}-mini-fur`} cx="35%" cy="28%" r="72%">
          <stop offset="0%" stopColor="#c4b3ff" />
          <stop offset="45%" stopColor="#8466ff" />
          <stop offset="100%" stopColor="#4c2db8" />
        </radialGradient>
        <radialGradient id={`${uid}-mini-cream`} cx="40%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#e2d8fa" />
        </radialGradient>
      </defs>
      <path
        d="M 8 15 L 5.5 5.8 L 14.5 10.5 Z"
        fill={`url(#${uid}-mini-fur)`}
        stroke={INK_SOFT}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M 28 15 L 30.5 5.8 L 21.5 10.5 Z"
        fill={`url(#${uid}-mini-fur)`}
        stroke={INK_SOFT}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M 8.5 13.5 L 7.4 8.5 L 12.2 11 Z" fill="#f5b8e0" />
      <path d="M 27.5 13.5 L 28.6 8.5 L 23.8 11 Z" fill="#f5b8e0" />
      <ellipse
        cx="18"
        cy="20.5"
        rx="12.5"
        ry="10.8"
        fill={`url(#${uid}-mini-fur)`}
        stroke={INK_SOFT}
        strokeWidth="1.6"
      />
      <ellipse cx="14.5" cy="14" rx="4.5" ry="1.8" fill="#ffffff" opacity="0.32" />
      <path
        d="M 8 23 C 10.5 28.5 14 30.3 18 30.3 C 22 30.3 25.5 28.5 28 23 C 24 24.5 21 23 18 23.4 C 15 23 12 24.5 8 23 Z"
        fill={`url(#${uid}-mini-cream)`}
      />
      <path d="M 18 10.5 L 18 14.2" stroke={PLUM_DARK} strokeWidth="2.1" strokeLinecap="round" />
      <path
        d="M 14.6 11.4 L 15.2 13.9"
        stroke={PLUM_DARK}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M 21.4 11.4 L 20.8 13.9"
        stroke={PLUM_DARK}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {sleeping ? (
        <>
          <path
            d="M 11 20 Q 13 22 15 20"
            stroke={INK_SOFT}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M 21 20 Q 23 22 25 20"
            stroke={INK_SOFT}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <circle cx="13.2" cy="19.8" r="2.3" fill={EYE_DEEP} />
          <circle cx="12.4" cy="18.9" r="0.85" fill="#ffffff" />
          <circle cx="22.8" cy="19.8" r="2.3" fill={EYE_DEEP} />
          <circle cx="22" cy="18.9" r="0.85" fill="#ffffff" />
        </>
      )}
      <ellipse cx="10.2" cy="23.2" rx="2.2" ry="1.2" fill={BLUSH} opacity="0.65" />
      <ellipse cx="25.8" cy="23.2" rx="2.2" ry="1.2" fill={BLUSH} opacity="0.65" />
      <path
        d="M 15.6 24.2 Q 16.8 25.8 18 24.5 Q 19.2 25.8 20.4 24.2"
        stroke={INK_SOFT}
        strokeWidth="1.5"
        strokeLinecap="round"
        fill="none"
      />
      {santaHat && (
        <g>
          <path
            d="M 11.5 11.2 C 13 4.2, 20.5 2.5, 25.2 6.8 C 27 8.4, 27.6 10, 27 11.4 L 23.5 11.5 Z"
            fill="#dc2626"
            stroke={INK_SOFT}
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <rect
            x="10.4"
            y="9.8"
            width="14.6"
            height="3.3"
            rx="1.65"
            fill="#ffffff"
            stroke={INK_SOFT}
            strokeWidth="1.1"
          />
          <circle cx="27.2" cy="11.2" r="2.2" fill="#ffffff" stroke={INK_SOFT} strokeWidth="1.1" />
        </g>
      )}
    </svg>
  );
}
