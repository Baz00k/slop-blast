import dmSans from "@fontsource/dm-sans/files/dm-sans-latin-400-normal.woff2?url";
import dmSansBold from "@fontsource/dm-sans/files/dm-sans-latin-700-normal.woff2?url";
import manrope from "@fontsource/manrope/files/manrope-latin-700-normal.woff2?url";
import manropeRegular from "@fontsource/manrope/files/manrope-latin-400-normal.woff2?url";

/** Some embedded browsers retain failed CSS FontFaces for their entire session.
 * Retry with fresh faces, then fall back to system text instead of blank labels.
 */
export async function recoverFonts() {
  if (!("fonts" in document) || typeof FontFace === "undefined") return;
  await Promise.all(
    [
      ["DM Sans", dmSans, "400"],
      ["DM Sans", dmSansBold, "700"],
      ["Manrope", manropeRegular, "400"],
      ["Manrope", manrope, "700"],
    ].map(async ([family, url, weight]) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const face = new FontFace(family, `url(${JSON.stringify(url)})`, {
            weight,
            display: "swap",
          });
          document.fonts.add(await face.load());
          return;
        } catch {
          // Never add failed faces: they can suppress even system fallback text.
        }
      }
    }),
  );
}
