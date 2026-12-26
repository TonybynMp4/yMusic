import { useQuery } from "@tanstack/react-query";

import { source } from "@/components/Art";

type Rgb = readonly [number, number, number];

/** The side of the square a cover is shrunk to before its colour is picked. */
const SAMPLE = 8;

/**
 * A cover's main colour from its pixels, as RGBA bytes: the average of every
 * pixel, each weighted by how vivid it is, so a bright red on a grey wall
 * comes out red rather than a muddy mix. Black and white art gives a grey.
 * Null only when there are no pixels.
 */
export function vividColor(pixels: ArrayLike<number>): Rgb | null {
  let [r, g, b, total] = [0, 0, 0, 0];
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [pr, pg, pb] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    const max = Math.max(pr, pg, pb);
    const min = Math.min(pr, pg, pb);
    // Saturation times brightness, plus a little so grey art still averages.
    const weight = ((max - min) / 255) * (max / 255) + 0.02;
    r += pr * weight;
    g += pg * weight;
    b += pb * weight;
    total += weight;
  }
  if (total === 0) return null;
  return [Math.round(r / total), Math.round(g / total), Math.round(b / total)];
}

/**
 * `color` made bright enough to glow on a dark card: the same hue, lifted to
 * a fixed brightness, with its saturation pushed up. A cover that averages to
 * dark navy comes out a clear blue. Grey stays grey.
 */
export function glow([r, g, b]: Rgb): Rgb {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return [GLOW, GLOW, GLOW];
  const saturation = (max - min) / max;
  // Barely tinted art stays neutral rather than turning a random hue.
  const vivid = saturation < 0.08 ? 0 : Math.min(1, saturation * 1.8 + 0.15);
  const lift = (channel: number) => {
    const hue = (channel - min) / (max - min || 1);
    return Math.round(GLOW * (1 - vivid * (1 - hue)));
  };
  return [lift(r), lift(g), lift(b)];
}

/** How bright a glow is, out of 255. */
const GLOW = 210;

async function sample(url: string): Promise<Rgb | null> {
  const image = new Image();
  // The `img` scheme allows any origin, so the canvas stays readable.
  image.crossOrigin = "anonymous";
  image.src = source(url);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SAMPLE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) return null;
  context.drawImage(image, 0, 0, SAMPLE, SAMPLE);
  return vividColor(context.getImageData(0, 0, SAMPLE, SAMPLE).data);
}

/**
 * The colour a card glows in for the cover at `url`, as an `rgb()` string.
 * Undefined until the cover has been read, or when it can't be.
 */
export function useCoverColor(url: string | undefined): string | undefined {
  const color = useQuery({
    queryKey: ["cover-color", url],
    queryFn: () => sample(url!),
    enabled: url !== undefined,
    staleTime: Infinity,
    retry: false,
  }).data;
  return color ? `rgb(${glow(color).join(" ")})` : undefined;
}
