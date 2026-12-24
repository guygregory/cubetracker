# Cube Tracker

[Cube Tracker](https://cubetracker.guygregory.com) follows a standard 3×3 cube in the browser. Camera frames stay in memory on the device. No account, backend, analytics or model service is required.

## Use

1. Allow camera access and center your cube in even light. Hold it square-on or angle it to show two or three faces. A separate grid follows each detected face. Hold the cube briefly for the colors to appear on the replica. Move your fingers away from highlighted squares or tilt slightly to reduce glare.
2. Rotate the whole cube slowly without twisting layers. Keep a familiar edge in view as you bring a new center around. A small ring marks a color inferred from the cube rules. Gray squares still have several possible colors. Show the inferred squares too. A face counts once all nine squares have been seen, including across overlapping views.
3. If a color looks wrong, show that face again. Hold still for about a second while the app checks the square with a dashed outline. It can correct a single mistake even when other squares are covered and marked in amber. If prompted, include a neighboring face to help identify the position.
4. Show all six faces, including the top and bottom. Live tracking starts automatically when the position passes validation. Turn a layer, then pause. Two or three visible faces give the best evidence for which layer moved.
5. Show another side to reveal a hidden turn. If prompted, show the requested center with the specified neighbor above it. Keep the layers still during recovery. Use **Reset scan** to start over.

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

The tests project generated sticker grids through a virtual camera, including isolated blue strips, partially hidden faces, warm indoor lighting, narrow seams and large blocks of a single color. They check the measured pose, simultaneous face placement and the end positions of all 27 animated layer turns. Independent enumeration checks the possible colors on nearly complete cubes. Timed input tests cover shake, sudden incorrect readings, changing distance and deliberate rotation.

The browser first denies camera access, then grants it for the tested origin. It sends generated frames through a simulated video stream, checks the 54 stickers, switches cameras, measures the replica's size and samples consecutive frames during a turn. It checks a misread edge with a hidden corner, portrait video alignment and mobile panel positions as prompts change. It also verifies that network requests are same-origin GETs. Verify tracking separately with a physical cube and different lighting and cameras.

## Implementation and limits

- The OpenCV worker checks for two dividers in each direction and pairs adjacent edges in opposite winding order. With faint seams it can fit the outside corners as two faces sharing an edge or three meeting at one point. Five distinct corners can be enough when a shared edge meets a straight section of the outline. Each projected grid still needs independent evidence in the image.
- The detector fits a single 3D cube using `solvePnP`. The preview and detector share the same cropped camera image. Both sampling and the camera overlay project the same unit squares. A narrow face needs evidence for its larger neighbor. A hand can break a contour if enough intersections remain visible to verify a projected neighbor.
- The motion filter waits for a second consistent reading after a sudden jump. It smooths small changes in angle and size more than sustained motion. Each grid follows its physical face even when the most visible face changes. Brief losses and uncertain colors do not immediately clear the guides or change the prompts. Very fast movements can take a moment to catch up.
- The scanner considers the 24 rotations of the cube. A lone face can leave its roll or placement ambiguous. Camera motion and the guided order break ties. If a later view contradicts that placement, the scanner can relocate an isolated face as a whole. It preserves observations of shared edges.
- `src/rules.mjs` checks each proposed placement against a physical 3×3. The six centers use standard white/yellow, red/orange and blue/green opposites. Showing three adjacent centers fixes all six. For each possible center arrangement, the scanner matches the eight unique corners and twelve unique edges to their positions. It enforces cyclic corner order, zero total twist and flip, and equal permutation parity. Each color has one center, four corner stickers and four edge stickers.
- For the current placement, a hidden color appears only if every legal completion agrees on it. Inferences stay separate from camera samples. A contradictory reading leaves the replica intact while the scanner requests a recheck. A plausible but incorrect color can still require another angle to expose the conflict.
- During scanning each square settles independently. Two steady readings of the same replacement color can correct a single sticker when the surrounding pattern agrees and the combined measurements still describe a possible cube. Changing a center requires stronger agreement. If a later view exposes a conflict, the scanner tests which earlier sticker could explain it, including on unfinished faces. It can retain a neighboring reading for another physical check once the disputed square is visible again.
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
