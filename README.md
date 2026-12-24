# Cube Tracker

[Cube Tracker](https://cubetracker.guygregory.com) follows a standard 3×3 cube in the browser. Camera frames stay in memory on the device. No account, backend, analytics or model service is required.

## Use

1. Allow camera access. Choose a camera and center one face inside the guide. Keep all nine squares visible in even light. The grid follows the face when detected. If a square is highlighted, move your fingers clear or tilt slightly to reduce glare.
2. Starting with any face, rotate the whole cube in the direction shown in the preview. The direction cue adjusts when you mirror the preview. Keep the top fixed. Repeat for all four sides, then return to the first face. Tilt to show the top, then the bottom. Follow the on-screen center colors.
3. Tracking begins after the six faces form a legal position. Turn one layer at a time, pausing to show a steady face. The tracker holds the last confirmed state while a turn is hidden. Show another face to reveal the change.
4. If prompted, show the requested center with the specified neighbor above it. Keep the layers still during recovery. Use **Reset scan** to start over.

Front shows the camera-facing side. Rear shows the opposite side. Mirror preview flips only the video and guide. Stop camera releases the device while preserving the scan in the tab. Reloading clears it.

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

The browser first denies camera access, then grants it for the tested origin. It uses Chromium's simulated camera and known canvas frames to exercise OpenCV, scan validation, view controls, switching and recovery. The suite checks that network requests are same-origin GETs. Verify tracking separately with a physical cube and different lighting and cameras.

## Implementation and limits

- The vision worker fits a perspective transform to detected tiles at the observed scale. For solid stickerless faces with faint seams, it can also find the colored boundary and check for recessed intersections. It samples nine patches around the tile centers, avoiding the printed logo on the middle tile. It flags high variation or darkness, then compares HSV colors against the six scanned centers. The initial prompts assume standard white/yellow, red/orange and blue/green opposite pairs.
- Cube.js models moves and rotations. Validation checks sticker counts, unique pieces, orientation sums and permutation parity. Tracking tries unchanged positions, single turns including middle slices, then up to two missed turns. Ambiguity can trigger another directed view or a fresh scan.
- A single view cannot always distinguish a face turn from a whole-cube roll, or determine what happened out of sight. If a simple tilt reveals a likely hidden turn, the replica can preview the change while **Checking**. An aligned side view confirms or corrects the estimate. Fast turns, glare, low contrast seams, unusual colors or a covered center can cause missed or incorrect readings.

## Hosting and third-party assets

GitHub Pages serves the root of `main` with the custom domain in `CNAME`. The site includes its runtime dependencies so no CDN is needed. Files copied from npm packages are in `vendor/` with their licenses.

| File | Package and source | License |
| --- | --- | --- |
| cube.js | cubejs 1.3.2, lib/cube.js | MIT |
| opencv.js | @techstark/opencv-js 4.12.0-release.1, dist/opencv.js | Apache-2.0 |
| manrope.woff2 | @fontsource-variable/manrope 5.3.2, files/manrope-latin-wght-normal.woff2 | OFL-1.1 |
