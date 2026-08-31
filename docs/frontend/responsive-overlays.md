# Responsive overlays

Menus, popovers, and dialogs in the shared web/mobile renderer use
`ResponsiveOverlay` primitives from
`packages/desktop-app/src/components/ResponsiveOverlay.tsx`.

## Presentation contract

- Desktop menus stay anchored to their trigger and are clamped inside the visual viewport.
- Below 640px, anchored menus become bottom sheets with a backdrop, safe-area padding, bounded
  height, and internal scrolling.
- Dialogs use the same blue-tinted surface, border, shadow, grabber, and responsive sheet treatment.
- Menu rows use a minimum 48px touch target and a consistent icon, label, and subtitle hierarchy.
- Tall content scrolls inside the overlay. The overlay itself must not extend outside the current
  visual viewport when the software keyboard, rotation, or browser chrome changes available space.

## Ownership

`AnchoredMenu` owns positioning and the desktop-to-sheet transition. `Dialog` owns modal
semantics, focus-independent close behavior, body scroll locking, and full-screen compact variants.
Both render `ResponsiveOverlaySurface` so product surfaces do not create local color, radius,
shadow, or mobile overflow rules.

Attachment actions and account/agent launcher menus use `AnchoredLauncherMenu`. Recent chats use
`AnchoredMenu` directly because it needs a titled, tall body. Agent settings uses `Dialog`.
New menu or dialog surfaces should compose these existing components instead of introducing
absolute-positioned panels or surface-specific mobile CSS.