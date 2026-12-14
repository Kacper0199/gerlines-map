import type { ComponentType, SVGProps } from "react";
import type { PhosphorWeight } from "./phosphor-set.ts";

export type IconWeight = PhosphorWeight;

type SvgProps = Omit<SVGProps<SVGSVGElement>, "children" | "viewBox">;

export interface IconProps<Weight extends IconWeight = "regular"> extends SvgProps {
  /** Edge length; 1em when the surrounding control does not size its icons. */
  readonly size?: number | string | undefined;
  readonly weight?: Weight | undefined;
}

/** Any icon of the set in its regular weight, for props that take an icon component. */
export type Icon = ComponentType<IconProps>;

/** One path, or the tinted area and the outline of a duotone glyph. */
export type GlyphPaths = string | readonly [shade: string, outline: string];

const STROKED = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 16,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

function Glyph({
  size = "1em",
  paths,
  stroked = false,
  ...props
}: SvgProps & {
  readonly size?: number | string | undefined;
  readonly paths: GlyphPaths;
  readonly stroked?: boolean;
}) {
  const [shade, outline] = typeof paths === "string" ? [undefined, paths] : paths;
  const named = props["aria-label"] !== undefined;
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: an icon is hidden or named by its aria-label
    <svg
      aria-hidden={named ? undefined : true}
      role={named ? "img" : undefined}
      viewBox="0 0 256 256"
      width={size}
      height={size}
      {...(stroked ? STROKED : { fill: "currentColor" })}
      {...props}
    >
      {shade === undefined ? null : (
        <path d={shade} fill="currentColor" stroke="none" opacity={0.2} />
      )}
      <path d={outline} />
    </svg>
  );
}

export function createIcon<const Weights extends Partial<Record<IconWeight, GlyphPaths>>>(
  name: string,
  weights: Weights & { readonly regular: GlyphPaths },
) {
  const drawn: Partial<Record<IconWeight, GlyphPaths>> = weights;
  const icon = ({
    weight = "regular",
    ...props
  }: IconProps<Extract<keyof Weights, IconWeight> | "regular">) => (
    <Glyph paths={drawn[weight] ?? weights.regular} {...props} />
  );
  icon.displayName = name;
  return icon;
}

/** A glyph of our own, drawn as strokes of the Phosphor regular weight (16 units on the 256 grid). */
export function createRailIcon(name: string, strokes: readonly string[], shade?: string) {
  const outline = strokes.join("");
  const icon = ({ weight = "regular", ...props }: IconProps<"regular" | "duotone">) => (
    <Glyph
      stroked
      paths={weight === "duotone" && shade !== undefined ? [shade, outline] : outline}
      {...props}
    />
  );
  icon.displayName = name;
  return icon;
}
