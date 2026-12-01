import settings from './branding.json'
import { ink } from './base/theme-frame'

export const branding: { name: string; primaryColor: string; welcomeText?: string } = settings
const defaultTheme = '/rer-theme.css'
const customTheme = '/willow-brand.css'
const accent = branding.primaryColor.toLowerCase()
if (!/^#[0-9a-f]{6}$/.test(accent)) throw new Error('Willow primaryColor must be #rrggbb.')
export const brandTheme = accent === '#b1054f' ? defaultTheme : customTheme

// Keep the installer's static theme valid and let installed pages share the chosen accent.
export function brandStylesheet(request: Request): Response | null {
  if (brandTheme !== customTheme || new URL(request.url).pathname !== customTheme ||
    !['GET', 'HEAD'].includes(request.method)) return null
  const onAccent = ink(accent)
  const shade = onAccent === '#ffffff' ? '#000000' : '#ffffff'
  const css = `@import url('${defaultTheme}');
:root {
  --rer-accent: ${accent};
  --rer-accent-text: ${onAccent};
  --rer-link: ${accent};
  --rer-focus: ${accent};
  --willow-brand-accent: ${accent};
  --willow-brand-ink: ${onAccent};
  --willow-brand-hover: color-mix(in srgb, ${accent} 86%, ${shade});
  --willow-brand-wash: color-mix(in srgb, ${accent} 12%, white);
  --willow-brand-line: color-mix(in srgb, ${accent} 25%, white);
}
`
  return new Response(request.method === 'HEAD' ? null : css, {
    headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' },
  })
}
