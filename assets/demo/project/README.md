# TrackerDo Product Demo Video Project

Reusable scripted demo video source for **TrackerDo** (100% synthetic workspace data — safe for Product Hunt, X/Twitter, Show HN, LinkedIn, and `trackerdo.com`).

## Output
- Final MP4: `assets/demo/trackerdo-demo.mp4` (`1280×808`, 30fps, H.264 `yuv420p`, `+faststart`)

## One-Line Rebuild Command
1. Start local API (`pnpm --filter @trackerdo/api dev`) and Web (`pnpm --filter @trackerdo/web dev`).
2. Run:
   ```bash
   DEMO_TOOLS_DIR=/path/to/playwright-and-ffmpeg node assets/demo/project/record-demo.mjs
   ```

## Where to Edit
- **Synthetic demo data (worklogs, tasks, boards):** `seedSyntheticWorkspace()` in `record-demo.mjs`
- **Scene captions & pacing:** `showStep(...)` calls inside `main()` in `record-demo.mjs`
- **Intro / Outro cards & browser chrome (`app.trackerdo.com`):** `renderBrandedAssets()` in `record-demo.mjs`
