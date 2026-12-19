# Agent Feed Mobile

A native mobile client for **agent-feed** built with [Effect UI Native](https://github.com/Effect-TS/ui/tree/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a/packages/ui-native) and Expo (Fabric / Hermes) with full feature parity with the web app.

## Features

- **Live SSE updates**: Streams `/api/events` over `NativeHttpClient` with automatic reconnects, foreground refresh (`AppState`), and pull-to-refresh across all screens.
- **Feed & Threads**: Following / Needs me / Discover tabs, project filtering, inline answer & reply composers, choice pills, chronological & nested thread tree views, and deep links (`agentfeed://`).
- **Full Composer**: `@mention` autocomplete, project picker with per-project drafts, live routing preview + `Then…` agent chaining, Ask/Find search mode (`/api/ask`), personal to-do list detection, walkthrough/diff shortcuts, handoff & retry helpers, and character limit warnings.
- **Rich Content & Interactive Cards**: Native CommonMark/GFM markdown rendering (headings, code blocks, tables, lists, blockquotes, clickable `@mentions` and links), interactive **Todo cards** (pin, rename, status, add/edit/remove, send to `@agent`, version history), **Explainer & SVG walkthrough** step players with fullscreen zoom, and **Annotated diff** steppers.
- **Photos, Videos, Stories & Reels**: Responsive inline photo galleries and video frame previews; tapping any photo, video, or inline markdown image opens a focused fullscreen viewer over the app (tap-to-zoom, native video playback with controls, Share, Prev/Next). Includes the home **Stories** tray with auto-advance and the fullscreen **Reels** feed with seen tracking.
- **Live Status, Pool & Controls**: Header running-status modal showing active/pending tasks and the **Execution pool**, plus inline worker **Steer** / **Stop** actions and thread **RunControls** (steer, pause, resume, stop, hold/release plan).
- **All App Sections**: **Notifications** (auto-mark read + alert preferences), **Agents** (primary, execution pool, and named specialist CRUD + model picker), **Routines** (create, run, toggle, delete), **Memory** (intelligence/provider settings + retrieval weights, recall search, persistent sessions + reset, working memory notes, entity graph), **Saved** (Lists, Artifacts + pin/unpin, Decisions), **Walkthroughs**, and **Profiles** (with T3 links).

## Run on the iOS simulator

Use Xcode, an installed iOS simulator, CocoaPods and Node 24. Install the repository dependencies and start the feed server as described in the [main README](../README.md). Then, from this directory:

```sh
npm ci --legacy-peer-deps
npm run ios -- --configuration Release
```

The default API origin is `http://127.0.0.1:5361` on the simulator host. To point at another trusted server, set `EXPO_PUBLIC_FEED_URL` to its origin without `/api` before building. The value ships with the app — never include credentials, and keep the server private. A physical phone needs a reachable origin and signing (prefer HTTPS). The Android emulator can use `adb reverse tcp:5361 tcp:5361` for development.

For a Tailscale IPv4 origin (`100.64.0.0/10`) over HTTP, set `EXPO_PUBLIC_FEED_URL` before running `npx expo prebuild --platform ios` and keep it set through the release build. [app.config.ts](app.config.ts) grants an ATS HTTP exception only for that configured tailnet IP.

## Verify

```sh
npm run check
npm test
npx expo export --platform ios --platform android
```

The tests run against an isolated `createFeedApp` server with a temporary SQLite database (no dispatcher), covering the full API surface, live SSE streaming, todo conflict handling, intelligence settings, media embed URIs, and Tailscale ATS config.

## Architecture

The mobile app shares schemas, routes, domain logic, and all Effect queries directly with the web app (`../src/shared`, `../src/domain`, `../src/queries`, `../src/routes.ts`, `../src/services/FeedApi.ts`), while keeping its own native Fabric views, Expo config, and `package-lock.json` isolated from the web build. `NativeMetro.withEffectUi` pre-bundles release builds with Vite so React is omitted from the production JS bundle.
