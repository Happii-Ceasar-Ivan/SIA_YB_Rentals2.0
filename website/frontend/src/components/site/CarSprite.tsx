// The three fleet cars as one sprite (DESIGN.md "Fleet cars"). Render once per
// page; <Car/> points at these symbols. Generic shapes, not manufacturer art.
export function CarSprite() {
  return (
    <svg
      width="0"
      height="0"
      style={{ position: "absolute" }}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        {/* Economy Sedan: Vios-style three-box profile, facing right */}
        <symbol id="car-sedan" viewBox="0 0 122 46">
          <path
            style={{
              fill: "var(--car-body)",
              stroke: "var(--car-stroke)",
              strokeWidth: 1.2,
            }}
            d="M6 34 L8 27 Q10 24 18 23 L36 21 L47 12 Q51 10 57 10 L76 10 Q82 10 86 14 L94 21 L108 23 Q114 24 115 28 L116 34 Q116 37 112 37 L10 37 Q6 37 6 34 Z"
          />
          <path style={{ fill: "var(--car-sill)" }} d="M9 33 H114 V35 H9 Z" />
          <path
            style={{ fill: "var(--car-glass)" }}
            d="M51 13 L59 13 L59 20.5 L41 20.5 Z"
          />
          <path
            style={{ fill: "var(--car-glass)" }}
            d="M62 13 L76 13 Q80 13 83 16 L87.5 20.5 L62 20.5 Z"
          />
          <path
            style={{ fill: "var(--sodium-amber)" }}
            d="M109 25.5 h5.5 v2.5 h-5.5 z"
          />
          <path
            style={{ fill: "var(--signal-red)" }}
            d="M6.5 26.5 h3 v3 h-3 z"
          />
          <circle style={{ fill: "var(--tyre)" }} cx="28" cy="37" r="7" />
          <circle
            style={{ fill: "var(--amber-unlit)" }}
            cx="28"
            cy="37"
            r="2.8"
          />
          <circle style={{ fill: "var(--tyre)" }} cx="94" cy="37" r="7" />
          <circle
            style={{ fill: "var(--amber-unlit)" }}
            cx="94"
            cy="37"
            r="2.8"
          />
        </symbol>
        {/* Family SUV: Innova-style MPV, tall roof, three window rows */}
        <symbol id="car-suv" viewBox="0 0 122 46">
          <path
            style={{
              fill: "var(--car-body)",
              stroke: "var(--car-stroke)",
              strokeWidth: 1.2,
            }}
            d="M14 35 L14 18 Q14 14 18 13 L28 12 L35 5 Q37 3 41 3 L86 3 Q90 3 93 6 L101 14 L109 16 Q114 17 114 23 L114 35 Q114 38.5 110 38.5 L18 38.5 Q14 38.5 14 35 Z"
          />
          <path style={{ fill: "var(--car-sill)" }} d="M16 32 H112 V34 H16 Z" />
          <path
            style={{ fill: "var(--car-glass)" }}
            d="M38 7 L48 7 L48 13 L31 13 Z"
          />
          <path style={{ fill: "var(--car-glass)" }} d="M51 7 H68 V13 H51 Z" />
          <path
            style={{ fill: "var(--car-glass)" }}
            d="M71 7 H87 Q89 7 91 9 L95 13 H71 Z"
          />
          <path
            style={{ fill: "var(--sodium-amber)" }}
            d="M108 19 h5 v3 h-5 z"
          />
          <path
            style={{ fill: "var(--signal-red)" }}
            d="M14.5 17 h3 v4 h-3 z"
          />
          <circle style={{ fill: "var(--tyre)" }} cx="34" cy="38" r="7.5" />
          <circle
            style={{ fill: "var(--amber-unlit)" }}
            cx="34"
            cy="38"
            r="3"
          />
          <circle style={{ fill: "var(--tyre)" }} cx="94" cy="38" r="7.5" />
          <circle
            style={{ fill: "var(--amber-unlit)" }}
            cx="94"
            cy="38"
            r="3"
          />
        </symbol>
        {/* Premium Van: Urvan NV350-style box van, short nose, sliding door */}
        <symbol id="car-van" viewBox="0 0 122 46">
          <path
            style={{
              fill: "var(--car-body)",
              stroke: "var(--car-stroke)",
              strokeWidth: 1.2,
            }}
            d="M5 38 L5 8 Q5 4 9 4 L93 4 Q98 4 101 8 L108 18 Q115 20 116 26 L116 38 Q116 40 112 40 L9 40 Q5 40 5 38 Z"
          />
          <path style={{ fill: "var(--car-sill)" }} d="M7 35 H114 V37 H7 Z" />
          <path style={{ fill: "var(--car-glass)" }} d="M10 8 H28 V18 H10 Z" />
          <path style={{ fill: "var(--car-glass)" }} d="M31 8 H49 V18 H31 Z" />
          <path style={{ fill: "var(--car-glass)" }} d="M52 8 H70 V18 H52 Z" />
          <path style={{ fill: "var(--car-glass)" }} d="M74 8 H91 V18 H74 Z" />
          <path
            style={{ fill: "var(--car-glass)" }}
            d="M94 8 H97 Q99 8 100 9.5 L106 18 H94 Z"
          />
          <path style={{ fill: "var(--car-sill)" }} d="M72 8 H73 V34 H72 Z" />
          <path
            style={{ fill: "var(--sodium-amber)" }}
            d="M110 24 h5 v3 h-5 z"
          />
          <path style={{ fill: "var(--signal-red)" }} d="M5.5 22 h3 v5 h-3 z" />
          <circle style={{ fill: "var(--tyre)" }} cx="24" cy="40" r="7.5" />
          <circle
            style={{ fill: "var(--amber-unlit)" }}
            cx="24"
            cy="40"
            r="3"
          />
          <circle style={{ fill: "var(--tyre)" }} cx="98" cy="40" r="7.5" />
          <circle
            style={{ fill: "var(--amber-unlit)" }}
            cx="98"
            cy="40"
            r="3"
          />
        </symbol>
      </defs>
    </svg>
  );
}
