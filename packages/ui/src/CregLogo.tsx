import React, { type SVGProps } from "react";

// Creg's canonical 8-petal mark (extracted verbatim from Twetch web/src/components/navConfig.tsx).
export const CREG_PETALS = [
  "M32.74 32.74Q22.99 18.82 32.74 1.84Q42.49 18.82 32.74 32.74Z",
  "M32.74 32.74Q35.69 16 54.59 10.89Q49.48 29.79 32.74 32.74Z",
  "M32.74 32.74Q46.66 22.99 63.64 32.74Q46.66 42.49 32.74 32.74Z",
  "M32.74 32.74Q49.48 35.69 54.59 54.59Q35.69 49.48 32.74 32.74Z",
  "M32.74 32.74Q42.49 46.66 32.74 63.64Q22.99 46.66 32.74 32.74Z",
  "M32.74 32.74Q29.79 49.48 10.89 54.59Q16 35.69 32.74 32.74Z",
  "M32.74 32.74Q18.82 42.49 1.84 32.74Q18.82 22.99 32.74 32.74Z",
  "M32.74 32.74Q16 29.79 10.89 10.89Q29.79 16 32.74 32.74Z",
] as const;

export function CregLogo({
  size = 40,
  color = "currentColor",
  weight = "fill",
  ...props
}: {
  size?: number | string;
  color?: string;
  weight?: "regular" | "fill";
} & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="-1.5 -1.5 68.48 68.48"
      width={size}
      height={size}
      fill="none"
      stroke={color}
      strokeWidth={weight === "fill" ? 5.5 : 4.2}
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {CREG_PETALS.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
