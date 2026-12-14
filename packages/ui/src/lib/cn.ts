import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";
import { TYPOGRAPHY_TOKENS } from "../theme/tokens.ts";

const twMerge = extendTailwindMerge<"gl-type">({
  extend: {
    theme: { spacing: ["target"] },
    classGroups: { "gl-type": [{ type: Object.keys(TYPOGRAPHY_TOKENS) }] },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
