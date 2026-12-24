# Cube Tracker

[Cube Tracker](https://cubetracker.guygregory.com) follows a standard 3×3 cube in the browser. Camera frames stay in memory on the device. No account, backend, analytics or model service is required.

## Use

1. Allow camera access and center your cube in even light. Hold it square-on or angle it to show two or three faces. A separate grid follows each detected face. Hold the cube briefly for the colors to appear on the replica. Move your fingers away from highlighted squares or tilt slightly to reduce glare.
2. Rotate the whole cube slowly without twisting layers. Keep a familiar edge in view as you bring a new center around. Hold each view briefly. Previously scanned colors stay attached to their centers. A face counts once all nine squares have been seen, including across overlapping views.
3. Show all six faces, including the top and bottom. Live tracking starts automatically when the position passes validation. Turn a layer, then pause. Two or three visible faces give the best evidence for which layer moved.
4. Show another side to reveal a hidden turn. If prompted, show the requested center with the specified neighbor above it. Keep the layers still during recovery. Use **Reset scan** to start over.

**Front** follows the camera's view of the cube. **Rear** shows the opposite view. Both follow its tilt, roll and apparent size. **Mirror preview** flips only the camera image and its grids. **Stop camera** releases the device while preserving the scan in the tab. Reloading clears it.

## Develop

Use Node.js 20+ and Chromium. No build step is needed. From the repository root run

```sh
npm ci
npm start
```

Open the local server on port 3000 using localhost. Set `PORT` to choose another port. Camera access requires a secure context (HTTPS or localhost).

```sh
npm test
npm run test:browser
```

The browser suite uses Playwright Core with `/usr/bin/chromium` (override with `CHROMIUM`). It starts a temporary loopback server by default. To check the published site in a fresh browser context, run

```sh
SITE_URL=https://cubetracker.guygregory.com/ npm run test:browser
```

The tests project generated sticker grids through a virtual camera, including partially hidden faces, warm indoor lighting, narrow seams and large blocks of a single color. They check the measured pose, simultaneous face placement, legal positions and the end positions of all 27 animated layer turns. Timed input tests cover shake, sudden incorrect readings, changing distance and deliberate rotation.

The browser first denies camera access, then grants it for the tested origin. It sends generated frames through a simulated video stream, checks the 54 stickers, switches cameras, measures the replica's size and samples consecutive frames during a turn. It also checks that the mobile panels stay in place as prompts change and that network requests are same-origin GETs. Verify tracking separately with a physical cube and different lighting and cameras.

## Implementation and limits

- The OpenCV worker finds grids of tiles and color boundaries, then pairs edges in opposite winding order. It checks for divisions along both grid axes so a single band of color is less likely to be mistaken for a complete face. It estimates one 3D pose across the visible planes using `solvePnP`. If a hand breaks a contour, a neighboring plane can locate that grid. Visible intersections must support the estimate before the worker samples colors.
- The motion filter waits for a second consistent reading after a sudden jump. It smooths small changes in angle and size more than sustained motion. Each grid follows its physical face even when the most visible face changes. Brief losses and uncertain colors do not immediately clear the guides or change the prompts. Very fast movements can take a moment to catch up.
- Each face is identified by its center. The scan assumes standard white/yellow, red/orange and blue/green opposite pairs. Two visible centers locate the cube among 24 rigid orientations. For a face seen in isolation, the tracker uses the preceding pose, the scan instructions and, when unique, a legal in-plane orientation. Uncertain readings stay out of confirmed faces. Rechecks are staged separately.
- Cube.js validates counts, unique pieces, orientation sums and permutation parity. Tracking compares the visible stickers together against the confirmed position, all single layers including middle slices and up to two missed turns. Ambiguity can trigger a request for another angle or a guided recheck.
- The canvas renderer projects the whole cube with the measured pose. During a detected turn it draws three depth-ordered slabs and rotates only the moving layer. The turn animation starts when a change is recognized. Its duration is illustrative. The angle and size are estimates based on the camera image. The renderer respects reduced-motion preferences.
- A lone face cannot always distinguish a face turn from a whole-cube roll. A turn wholly out of sight can only be reconstructed when it changes a visible pattern. The replica can preview a likely change while **Checking**. An aligned view confirms or corrects the estimate. Severe blur, glare, very narrow side views or covered centers can cause missed or incorrect readings.

## Hosting and third-party assets

GitHub Pages serves the root of `main` with the custom domain in `CNAME`. The site includes its runtime dependencies so no CDN is needed. Files copied from npm packages are in `vendor/` with their licenses.

| File | Package and source | License |
| --- | --- | --- |
| cube.js | cubejs 1.3.2, lib/cube.js | MIT |
| opencv.js | @techstark/opencv-js 4.12.0-release.1, dist/opencv.js | Apache-2.0 |
| manrope.woff2 | @fontsource-variable/manrope 5.3.2, files/manrope-latin-wght-normal.woff2 | OFL-1.1 |
