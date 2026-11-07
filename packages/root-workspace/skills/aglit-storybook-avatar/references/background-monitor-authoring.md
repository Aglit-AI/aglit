# Backgrounds with a live computer monitor

Generate separate room layers, never an avatar or app chrome baked into the image. Keep the approved opaque white/blue storybook palette, navy outlines and consistent furnishings across both orientations. Discover `p1_avatar` before saving; use `set_background`, then `get` in the same authorized chat/device scope. Do not create a capture service or alternate endpoint.

## Sizes and composition

- Landscape: request **1536 x 1024 px (3:2)**. Leave the left 45% clear for the character. Put the monitor screen interior near **x=55%, y=27%, width=40%, height=29%**, desk below it, floor near y=85%. Keep the entire monitor visible.
- Portrait: request **1152 x 1536 px (3:4)**. Put the screen upper-right near **x=46%, y=27%, width=50%, height=22%**. Leave the lower-left clear for the character, roughly x=10%, y=43%, width=31%, height=45%. Keep feet on the floor and away from the monitor. Match the landscape room rather than stretching/cropping it.
- Treat these as generation targets, not final calibration. Generators may return another resolution at the same ratio. Inspect actual exported dimensions, preserve aspect ratio and measure the final bounds. The bundled portrait v3 is 1086 x 1448; landscape v3 is 1536 x 1024.

## Required black screen

The monitor must face the viewer squarely. Its **inner screen is one flat, unobstructed black/dark-navy rectangle**: no perspective, curved inner corners, reflections, illustrated UI, drawn code, text, characters, props, hands or lamps crossing it. Draw the blue/navy bezel outside that rectangle, stand below, desk below. Do not bake a desktop screenshot into the background: the runtime supplies actual authenticated live video there. Keep enough bezel margin for calibration.

## Save measured metadata

Measure screen interior pixel bounds on the FINAL image. Convert to percentages: x=100*left/imageWidth, y=100*top/imageHeight, width=100*screenWidth/imageWidth, height=100*screenHeight/imageHeight. All rectangles must fit within 0..100 and have positive dimensions. Measure an unobstructed character placement rectangle too. Use the background tool contract:

```json
{"action":"set_background","background":{"color":"#edf4ff","url":"/session-assets/.../landscape.png","monitor":{"x":55.6,"y":26.3,"width":40,"height":29},"character":{"x":13,"y":32,"width":31,"height":62},"mobile":{"url":"/session-assets/.../portrait.png","monitor":{"x":46.2,"y":26.8,"width":50,"height":21.8},"character":{"x":10,"y":43,"width":31,"height":45}}}}
```

Import each owned asset with the installed asset tool first; replace example URLs with returned values. Rectangles are tied to that exact export, never reused blindly. `mobile` is selected by the scene container width below 520px, not device identity. Both image and screen use the same fitted canvas, without cover-cropping or aspect distortion. Backgrounds without `monitor` retain the avatar-only room.

## Verify

In actual signed-in avatar/voice mode, confirm no floating thumbnail strip, real changing desktop video inside the bezel, correct alignment in wide and narrow containers, character feet on the floor, standard header/composer and toggle intact. Tap the monitor to expand through existing computer controls. Preserve authentication and device scope. Record both orientations; responsive browser checks do not prove native phone acceptance. Retain source artwork, final dimensions and measured metadata. Customizations fork user-owned copies and preserve prior settings.
