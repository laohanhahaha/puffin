// Estimate rendered width for SVG <text> (which cannot ellipsize via CSS) and truncate to fit.
// CJK / full-width glyphs are ~1em wide; Latin glyphs in our mono/sans faces are ~0.6em.
function glyphWidth(ch: string, fontPx: number) {
  const code = ch.codePointAt(0) ?? 0
  const wide =
    (code >= 0x2e80 && code <= 0x9fff) || (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xffef)
  return wide ? fontPx : fontPx * 0.62
}

export function fitSvgLabel(text: string, maxPx: number, fontPx = 11) {
  let width = 0
  const chars = [...text]
  for (let i = 0; i < chars.length; i += 1) {
    width += glyphWidth(chars[i], fontPx)
    if (width > maxPx) {
      const ellipsis = fontPx
      let out = chars.slice(0, i)
      let w = out.reduce((n, c) => n + glyphWidth(c, fontPx), 0)
      while (out.length > 0 && w + ellipsis > maxPx) {
        w -= glyphWidth(out[out.length - 1], fontPx)
        out = out.slice(0, -1)
      }
      return `${out.join('')}…`
    }
  }
  return text
}
