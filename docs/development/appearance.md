# Shared appearance colors
> Readable guide: [Appearance](../../.aglit/wiki/product/appearance.md). This file remains the working note.


`packages/types/src/appearance-palette.json` is the color source for the renderer,
website, native mobile shell and initial launch surfaces. Each role has a light
and dark value. Components consume roles; they do not choose their own white,
black or theme-specific hex values.

| Roles | Use |
| --- | --- |
| `canvas`, `surface`, `raised` | Page, panel and nested/control backgrounds |
| `text`, `secondary`, `border`, `focus` | Readable content, supporting labels, separators and focus |
| `primary`, `onPrimary` | Primary neutral action and its foreground |
| `accent`, `onAccent`, `accentSurface`, `accentBorder` | Brand action, selected state and Upgrade |
| `surfaceGradientStart`, `surfaceGradientEnd` | Composer and shared glass gradients |
| `code`, `onCode` | JavaScript, terminal and Markdown code surfaces |
| `success`, `successSurface`, `onSuccess`, `warning`, `danger`, `info` | Semantic state; use matching foregrounds for filled controls |
| `mediaSurface`, `mediaText`, `mediaBorder` | Live-stream pills over unpredictable video pixels |
| `voice`, `onVoice` | Intentionally white voice details, in both appearances |

Use `var(--aglit-color-surface)` and the corresponding role in shared CSS.
Generated `--aglit-color-<role>-rgb` triplets support transparent material fills.
Native React components use `useDevicePalette`; WebViews receive the same palette
before document content and report preference changes through their existing
bridge. A saved Light/Dark preference overrides the device; System follows it.

Keep native screenshots, video, artwork and app icons in their original colors.
Do not remap every `.bg-white` descendant: voice waveforms, cursor overlays and
other intentional foregrounds need explicit roles. Portalled dialogs and menus
must have their own appearance surface, rather than relying on an app ancestor.

After changing the palette, run:

```sh
node scripts/dev/generate-appearance-css.cjs
node scripts/dev/generate-appearance-css.cjs --check
```

The generator writes renderer CSS, the inline first-paint palette/preference
bootstrap in the four HTML entrypoints, and iOS/Android launch color resources.
Commit these outputs with the palette. Native launch-resource changes require a
matching native build; ordinary renderer and mobile JavaScript changes use HMR.
Verify actual chats, dialogs, previews, both appearances, a narrow viewport and
refresh. Compilation or a themed browser viewport does not establish native
mobile adoption.

Shared semantic Tailwind utilities are supplied by
`packages/shared-ui/src/styles/tailwind-preset.cjs` to both renderer configs.
`border-border`, `text-foreground`, `bg-card`, `bg-muted`, `ring-ring` and their
opacity variants resolve to the generated palette RGB roles. Keep this adapter
shared; missing semantic colors can leave borders using the inherited text color.

Use `--aglit-composer-fill` for every new-chat and existing-chat input, including
native phone and landscape layouts. It derives from the shared gradient roles in
`appearance-components.css`. Use `--aglit-line-soft` for quiet chrome separators.
Layout overrides must not force white backgrounds or borders over these roles.
Use the shared `StartupSplash` for route loading and account restoration; retain
phase labels in diagnostics rather than rendering separate loading screens.
The intentionally white `voice` role also supplies the stop button's inner glyph.
