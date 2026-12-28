# Cut Knot

**Cut. Knot. Done.** — 10% Excel + 10% board → enough for 100% of the task.

Most people only use about 10% of apps like Excel or Miro. Cut Knot is that slice: import sources, join them on a spatial **Board**, and refine in full-screen **Forge**.

## Interface

![Cut Knot Board](docs/board.png)

## What works today

- **Import & Persistence** — Real `.csv` (FR/US separators) and `.xlsx` import, `.cutknot` project save/open, CSV export.
- **Board** — Miro-style canvas with visible sheet previews, linking arrows, live **Golden** join (duplicate aggregation & orphan tracking), **KPI** cards with 1-click provenance, **10 flat chart types**, pinned comments, and zoom controls.
- **Forge** — Full-screen sheet view (`Select`, `Filter`, `Sort`, `SUM`, `IF`, `Group by`) with virtualized rendering tested up to 300k+ rows.
- **Auditable AI (optional)** — Proposes typed actions for explicit accept/refuse via Groq (`openai/gpt-oss-120b`); the deterministic engine computes all numbers, and every accepted step is logged with Undo in **What I've done**. Key stays local and encrypted via Electron `safeStorage` (or `GROQ_API_KEY`).

## Run

```bash
npm install
npm run dev
```

`npm run dev` starts Vite and opens the Electron window together. For the browser-only Vite server: `npm run dev:web`.

## Test

```bash
npm test
npm run test:all
```

`npm test` runs unit + e2e. `npm run test:all` also includes quality and 300k stress. Targeted: `test:unit`, `test:stress`, `test:e2e`, `test:electron`.

## Build

```bash
npm run build
npm run preview
```

Windows desktop (unsigned portable zip — no installer, no code signing, no auto-update). Build it on Windows x64: the DuckDB binary that goes into the app is the one npm installs for the machine it runs on.

```bash
npm run dist:win
```

The zip lands in `release/`. `npm run trial:duckdb` then measures DuckDB inside that app with 5 million rows (about 3 GB of temporary files).

## License

Copyright 2026 Hassen-Ti  
Licensed under the [Apache License, Version 2.0](LICENSE).
