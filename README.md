# archetypeai-swat-demo-nemotron

![SWaT dashboard: Omega flags P1–P3 as attack; NVIDIA Nemotron suggests upstream / local / downstream operator actions](images/swat-nemotron-dashboard.png)

SWaT water-treatment demo pairing **Archetype AI Newton Omega** with **NVIDIA Nemotron**:

- **Sensing — Newton Omega** (Archetype Inference API, Newton Omega 1.5, `omega-embedding`): per-channel embeddings + local KNN classify each of the six stages as normal / attack in real time.
- **Reasoning — NVIDIA Nemotron** (NVIDIA hosted API, `integrate.api.nvidia.com`, default `nvidia/nemotron-3.5-super-vl-120b-a12b`): when stages flag, Nemotron gets the stage states plus live sensor values vs. baseline and returns topology-checked upstream / local / downstream operator suggestions.

Forked from [`archetypeai-swat-demo-direct-query`](https://github.com/archetypeai/archetypeai-swat-demo-direct-query). The Omega calls moved to the Inference API (Omega 1.5 instead of 1.4), and the reasoning step changed:

- `/api/suggestions` calls Nemotron (`src/lib/server/nemotron.js`) by default. Newton C 2.6 (the parent's model) is called **in parallel** with Nemotron for every anomaly set, and a **Nemotron / Newton C** toggle in the Suggested actions panel switches between the two results — same prompt, parser and validation for both.
- Every model call is server-side. The parent's browser-direct suggestions path (which sent the Archetype API key to the browser via `/api/baselines`) is removed.
- Nemotron gets every stage's equipment list, and upstream/downstream cards that name the anomalous stage's own valves or pumps are dropped (see [Phase 3](#phase-3--reason-suggested-actions-via-nvidia-nemotron)).

## Concept

Same six-stage water treatment plant:

1. **P1** — Raw water intake and storage
2. **P2** — Chemical dosing (pre-treatment)
3. **P3** — Ultrafiltration (UF)
4. **P4** — UV dechlorination
5. **P5** — Reverse osmosis (RO)
6. **P6** — Backwash / cleaning

Six per-stage classifiers, each trained on its own sensor subset (n-shot normal vs attack). When a stage flags anomalous, the UI surfaces suggested actions on adjacent stages — framed as suggestions for a human operator.

## Stack

Svelte 5 + SvelteKit · Tailwind v4 · `@archetypeai/ds-lib-tokens` · bits-ui · layerchart · `umap-js` (server-side projection fit) · `plotly.js-dist-min` (client-side scatters) · NVIDIA hosted API for Nemotron (plain `fetch`, no SDK).

## Setup

```bash
cp .env.example .env
# edit .env: ATAI_API_KEY, ATAI_API_ENDPOINT, NVIDIA_API_KEY
# NVIDIA_API_KEY: create one at https://build.nvidia.com/settings/api-keys (free
# NVIDIA Developer Program). An NGC key used for pulling containers also starts with
# nvapi- but gets 403 on the hosted models.
# Optional: NEMOTRON_MODEL (default nvidia/nemotron-3.5-super-vl-120b-a12b), NVIDIA_API_ENDPOINT.

npm install

# One-time: compute per-channel mean/std over the n-shot training pool.
node scripts/build-scaler.js
# < 1 sec, writes data/scaler.json (~3 KB, committed).

# One-time: build the n-shot embedding library used by KNN.
node scripts/build-knn-library.js --step=20
# 1,128 session queries (all of a stage's channels in each), about 1.5-6 min.
# A library built with Omega 1.4 doesn't work with 1.5: rebuild it.
# Output: data/knn-library.json (~109 MB, gitignored — rebuild locally).

# Optional: background scatter of held-out playback windows for the viz panel.
node scripts/build-inference-sample.js --offset=1384098 --rows=6000
# writes data/inference-sample.json (gitignored). Offset 1384098 = row 0 of the
# held-out playback window, so the dots line up with what you actually replay.

# Optional: score the classifier on the held-out playback stream.
node scripts/eval-playback.js

npm test       # offline tests of the Archetype client
npm run dev
```

**Free trial:** the free trial also serves Newton Omega 1.5, so classification and Nemotron suggestions work there with `ATAI_API_ENDPOINT=https://try.archetypeai.app/api`. The Newton C 2.6 side of the toggle needs a production account.

Open the dev URL, press **Start analysis** (instant — no session warmup), then **Play** to replay the SWaT timeline at 10× real time and watch classifications stream in.

## How the demo interacts with Newton and Nemotron

Three flows: **build** (offline, one-time), **classify** (per playback window), **reason** (when anomalies change).

The **How it works** button in the menubar opens the same three flows as one diagram (`src/lib/components/ui/custom/how-it-works.svelte`).

### At a glance

**Scaler phase (offline, one-time, `node scripts/build-scaler.js`):**

1. Read `swat_normal.csv` + `swat_attack.csv` (4,000 rows total per channel).
2. Compute per-channel mean and standard deviation across the combined pool.
3. Save to `data/scaler.json`. Used by every Omega query so all windows share a common reference frame.

**Build phase (offline, one-time, `node scripts/build-knn-library.js --step=20`):**

1. Read `swat_normal.csv` (2,000 rows) and `swat_attack.csv` (2,000 rows).
2. Slide 128-row windows across each file with `step=20` (overlapping → 94 windows per class per stage, 188 per stage total).
3. For each window: apply the global scaler `(x − mean) / std` per channel, then embed **all of the stage's channels in one query** to an Omega session whose `window_size` is 128 → one row of `channels × 768` values → tag it `NORMAL` or `ATTACK` based on which file it came from.
4. Save all of these as `data/knn-library.json` (gitignored — exceeds GitHub's 100 MB cap; rebuilds in minutes).

**Runtime (per playback window, `/api/classify`):**

1. Take the 128 rows under the playhead.
2. Apply the same global scaler, then embed each stage's channels in one query to the server's Omega session → the joint embedding for the live window.
3. Compute Euclidean distance from this embedding to every embedding in the library.
4. Pick the 3 closest. Majority vote of their labels → predicted class.

KNN doesn't "train" in the way a neural net does — the library *is* the model. The build phase just embeds the n-shot examples once and stores them with their labels; every runtime prediction is a distance lookup against that stored set.

> **Normalization matters.** Every window is scaled with one global per-channel scaler, so the library and live windows share one reference frame. Library leave-one-out accuracy with Omega 1.5 is 100% for P1–P5 and 50% for P6 (only 2 sensors, mostly idle). This is the pattern the [`atai-newton-omega-inference-api`](https://github.com/archetypeai/agent-skills/tree/main/skills/atai-newton-omega-inference-api) skill prescribes.

> **Step size also matters.** `step=20` gives 94 overlapping windows per class; non-overlapping windows (`step=128`) give only 15.

### Phase 1 — Build the n-shot KNN library (offline)

```
scripts/build-knn-library.js
   │
   ├── read data/swat_normal.csv (2,000 rows of normal operation)
   ├── read data/swat_attack.csv (2,000 rows from attack periods)
   ├── for each stage (P1..P6):
   │     for each window (128 rows, step=20):
   │         POST /api/inference/sessions/{id}/query { model: omega-embedding, events: [data.numeric_array (ALL channels)] }
   │         ← one [num_channels × 768] row, label NORMAL or ATTACK
   │
   └── write data/knn-library.json
       { stages: { P1: { columns, embeddings: [{ label, vec }, ...] }, ... } }
```

Per-stage library: 94 NORMAL + 94 ATTACK embeddings (step=20).

### Phase 2 — Classify (every 128 rows during playback)

```
Browser tick loop                  SvelteKit /api/classify        Omega session
   │                                       │                            │
   │  every STEP_SIZE rows (128):          │                            │
   │  POST /api/classify { rows: [...] }   │                            │
   │  ────────────────────────────────────▶│                            │
   │                                       │  Promise.allSettled:       │
   │                                       ├── stage P1 → embed window ▶│
   │                                       ├── stage P2 → embed window ▶│
   │                                       ├── ... P3 P4 P5 P6 ────────▶│
   │                                       │◀── embeddings ─────────────│
   │                                       │                            │
   │                                       │  for each stage:           │
   │                                       │    local euclidean KNN     │
   │                                       │    (k=3) against library   │
   │                                       │    → label NORMAL|ATTACK   │
   │                                       │    project via PCA-2       │
   │                                       │    project via umap-js     │
   │                                       │                            │
   │◀── { stages: { P1: { label,           │                            │
   │     neighbors, coords:{pca,umap} },   │                            │
   │     ... } } ──────────────────────────│                            │
   │                                       │                            │
   │  update stage cards · update trail in │                            │
   │  embedding panel                       │                            │
```

Each tick is a single round-trip to `/api/classify`, which sends six parallel queries (one per stage) to the server's Omega session.

### Phase 3 — Reason (Suggested Actions via NVIDIA Nemotron)

Whenever the set of anomalous stages changes, the browser POSTs a structured plant-state snapshot to `/api/suggestions` (`src/routes/api/suggestions/+server.js`), which calls **NVIDIA Nemotron** server-side (`src/lib/server/nemotron.js`) and returns JSON cards routed to the correct upstream/local/downstream neighbour.

```
Browser                    SvelteKit /api/suggestions               NVIDIA integrate.api.nvidia.com
   │  { stageStatuses,            │                                          │
   │    stageSensors } ──────────▶│  cache hit on anomaly signature? ──▶ return
   │                              │  prompt = stage states + attack-stage    │
   │                              │    sensors vs. normal baseline           │
   │                              │    + equipment by stage                  │
   │                              │  POST /v1/chat/completions ─────────────▶│
   │                              │◀──── JSON array of cards ────────────────│
   │                              │  drop cards that fail topology or name   │
   │◀──── { suggestions, source } │    the anomalous stage's valves/pumps    │
```

- **Request:** `model: nvidia/nemotron-3.5-super-vl-120b-a12b`, `temperature: 0.2`, and `chat_template_kwargs: { enable_thinking: false }` to turn off Nemotron 3's reasoning trace (`/no_think` in the prompt is ignored by Nemotron 3).
- **Both models, in parallel:** when the anomaly set changes, the page sends two requests at once — `model: "nemotron"` and `model: "newton"` (`newton-c-2.6` on `POST /api/inference/query`, same system prompt in `instruction_prompt`). Each result is kept separately; the panel's **Nemotron / Newton C** toggle only switches which one is shown (Nemotron by default), so switching is instant and never refetches.
- **Timing (API only, not shown in the UI):** the server measures each model call alone (just before the call to the reply, excluding parsing and the browser hop) and returns it as `latency_ms`; a cached answer keeps the latency of the call that produced it. Measured on production (2026-12-29) with P1 and P3 flagged: Nemotron 3.7 s, Newton C 2.6 2.6 s.
- **Cache:** results are cached in memory per model + anomaly signature (e.g. `nemotron:P2,P3`), so a repeat — or switching back to a model already asked — returns instantly with `source: nemotron-cached` / `newton-cached`.
- **Validation:** each card's (origin, direction) must map to the expected target stage, and an upstream/downstream card may cite the anomalous stage's readings as evidence but not tell the operator to act on its valves (`MV…`) or pumps (`P…`) — those belong on the local card.

### The Omega session

The server opens one session on `omega-embedding` the first time it classifies a window, and reuses it for every stage:

```json
POST /api/inference/sessions
{ "model": "omega-embedding", "values": { "window_size": 128, "step_size": 128 } }
```

Each query carries one stage's window, channel first:

```json
POST /api/inference/sessions/{id}/query
{
  "model": "omega-embedding",
  "query": "",
  "events": [
    { "type": "data.numeric_array", "event_data": { "contents": [[/* channel 1: 128 values */], [/* channel 2 */], "..."] } }
  ]
}
```

and the answer is one row per window:

```json
{
	"response": {
		"success": true,
		"response": [
			[
				/* channels × 768 values */
			]
		]
	}
}
```

Things the client handles (`OmegaSession` in `src/lib/inference-client.js`):

- **Exactly one window per query.** Input shorter than `window_size` comes back as `success: false` with no message, so the client checks each channel's length before sending.
- **Sessions end.** A session ends when it expires or the model is redeployed, and then answers `409 session_not_running`; the client opens a new one and resends.
- **Session limit.** An organization can hold 16 open sessions on the model. The server cancels its session when it stops (`npm run dev` and Ctrl-C included), and the build scripts cancel theirs when they finish or fail.
- **Normalization.** Omega 1.5 standardizes each window itself and passes the window's original scale to the encoder; the shared scaler above still puts the library and live windows in one reference frame.

The app uses three models:

- **`omega-embedding`** (Newton Omega 1.5) through an Inference API session, for per-window classification embeddings.
- **NVIDIA Nemotron** (`NEMOTRON_MODEL`, default `nvidia/nemotron-3.5-super-vl-120b-a12b`) via `https://integrate.api.nvidia.com/v1` — for operator-suggestion JSON (default).
- **`newton-c-2.6`** (Newton C 2.6) on `POST /api/inference/query`, with the system prompt in `instruction_prompt` — the alternative behind the panel toggle.

## Embedding panel

Collapsed by default — click "Omega embeddings · 6-stage 2D projection" at the bottom to expand. Six small scatters, one per stage. Mode toggle: **PCA** vs **UMAP**.

![Dashboard with the embedding panel expanded: per-stage PCA scatters of Omega embeddings with LOO badges, under the live plant view and Nemotron suggested actions](images/swat-nemotron-embedding-panel.png)

Three layers per scatter:

- **Faint dots** — inference-timeline windows (build with `node scripts/build-inference-sample.js`), coloured by their ground-truth `normal`/`attack` label from `swat_raw_labeled.csv`. Shows where actual playback windows land in the embedding space, independent of what the library thinks.
- **Bright ringed dots** — the n-shot library examples KNN votes against (green = NORMAL, red = ATTACK).
- **Large ringed circle with a gray trail** — the current playback window, projected through the same PCA / UMAP that was fit on the library.

Each scatter also shows a **LOO** badge: leave-one-out KNN accuracy in the full (not 2D) embedding space, per stage. Green ≥80%, amber 65–80%, red <65%. This is the diagnostic for whether the classifier actually works for that stage — the 2D picture is a lossy summary, but LOO is computed on the real embeddings.

- **PCA-2** is computed by power iteration over the centered covariance of the library embeddings (linear, ~ms in JS, accurate transform on any new point).
- **UMAP-2** is fit with `umap-js` on the library embeddings. `umap.transform(new_embedding)` projects live windows into the same 2D space.
- Both projections are fit once at server boot and cached in memory; no offline script needed.

Why not t-SNE: t-SNE has no `transform()` for new points by construction — adding the live cursor would force a refit on every tick, producing a totally different layout each time.

## Data

### Attribution

The SWaT (Secure Water Treatment) dataset was created by [iTrust, Centre for Research in Cyber Security](https://itrust.sutd.edu.sg/) at the Singapore University of Technology and Design (SUTD). For published work, request the dataset through [iTrust's official channels](https://itrust.sutd.edu.sg/itrust-labs_datasets/).

11 consecutive days of 1-second readings from a scaled-down but fully operational six-stage water treatment plant — 7 days of normal operation followed by 4 days with 36 cyber-physical attack scenarios.

### Download (Kaggle mirror)

The fastest way to get started is the [Kaggle mirror of SWaT](https://www.kaggle.com/datasets/vishala28/swat-dataset-secure-water-treatment-system). Download the normal and attack CSVs and drop them in `data/`.

### Prep

The repo tracks the pre-processed outputs in `data/`:

- `swat_raw_labeled.csv` — full labeled timeline (source for all splits below)
- `swat_normal.csv` / `swat_attack.csv` — n-shot **training** examples (the KNN library)
- `swat_playback.csv` — the **held-out** stream the demo replays (see Data split below)
- `swat_quick_test_200.csv` — 200-row smoke test
- `swat_inference.csv` — inference subset
- `knn-library.json` — generated by `node scripts/build-knn-library.js`, not committed by default

If you want to regenerate the CSVs from a fresh Kaggle download, see `scripts/convert_swat_data.py` and `scripts/generate_labels.py` — ported verbatim from Archetype AI's internal SWaT batch examples.

### Data split — leakage-free by construction

Training (the n-shot KNN library) and playback (what the demo streams) come from **disjoint, contiguous time ranges**, so no played window is ever embedded into the library:

- The timeline is one long **normal** block followed by one **attack** block.
- **Training:** n-shot normal is drawn from the middle of the normal block; n-shot attack is drawn from a *later* slice of the attack block.
- **Playback (`swat_playback.csv`):** a separate contiguous slice — a normal lead-in → the normal→attack transition → early attack — that ends *before* the attack n-shot slice (with a gap between).

`scripts/generate_labels.py` carves these ranges (constants `PLAYBACK_NORMAL_LEAD`, `PLAYBACK_ATTACK_ROWS`, `NSHOT_ATTACK_GAP`) and **asserts** `playback ∩ n-shot = 0 rows` before writing — so the split can't silently regress. This is why playback reads its own file rather than seeking into the full timeline.

### What the held-out numbers show

Once train and playback are genuinely disjoint, the demo's behaviour is more honest — and more modest — than it first appears. `node scripts/eval-playback.js` scores every non-overlapping 128-row window of the held-out playback stream the same way `/api/classify` does; a window counts as flagged when any stage says ATTACK. On production (Omega 1.5, 2026-12-29):

|                                               | Result                                                  |
| --------------------------------------------- | ------------------------------------------------------- |
| Normal windows flagged (false alarms)         | **0 of 23**                                             |
| Attack windows flagged                        | **149 of 234** (64%)                                    |
| First flag after the normal→attack transition | **1,480 rows** (about 25 minutes of plant time at 1 Hz) |
| Attack windows flagged per stage              | P1 126 · P2 145 · P3 123 · P4 115 · P5 111 · P6 0       |

- **No false alarms on normal windows.**
- **Attacks are detected once they manifest, not the instant the label flips.** The first windows after the transition classify NORMAL; detection lights up further into the attack period, on windows that resemble the disjoint attack examples in the library. The attack label covers the whole attack period, including stretches where no attack is active, so 64% is a floor on per-window recall rather than a miss rate.
- **P6 never flags.** It has two sensors and is mostly idle; its library separates NORMAL from ATTACK no better than chance (LOO 50%).

**Why:** n-shot KNN can only recognize attacks that resemble something in its library, and SWaT's attack period is heterogeneous — the early attacks we play are a different signature than the (disjoint) attacks the library was built from. You can't add the early attacks to the library without re-introducing leakage, because they only occur in the region we play.

**The lesson this demo is meant to teach:** an earlier version drew its attack n-shot examples from the *same* rows it later replayed, so KNN was scoring played windows against near-copies of themselves — leakage that made detection look near-perfect. Removing it (the split above) reveals the true n-shot behavior. Treat the demo as *"detection fires as an attack grows into something the model has seen before,"* not as a perfect per-window detector. The **LOO badges** in the embedding panel measure separability *within the library* (a sanity check on the examples), which is a different and easier question than detecting genuinely unseen attacks.

## Scope caveats

- Anomaly labels in SWaT are plant-wide, not per-stage. Each per-stage classifier is a best-effort inference based on *that stage's own sensors* — we're explicitly *not* looking at labels to decide which stage saw the attack.
- The Suggested Actions panel is strictly Reason-layer: it surfaces operator guidance, never takes control actions. For any real deployment, actuation would require a separate safety-reviewed control path.
- Nemotron's wording can still be wrong in ways the validation can't catch (e.g. reading a low differential pressure as "membrane fouling"). The cards cite the numbers they're based on so the operator can check them.
- NVIDIA's free tier is rate-limited (about 40 requests/minute) and meant for development; the cache keeps the demo far below that. Hosted models are also retired on a schedule — `nvidia-nemotron-nano-9b-v2` was retired on 2026-08-26 — and `nemotron-3-ultra-550b-a55b`, this demo's earlier default, returned 404 for our account on 2026-12-29 — so if suggestions fail with a 404 or 410, pick a current model from the catalog and set `NEMOTRON_MODEL`.
- UMAP with 188 library points per stage is a low-data regime; the layout is suggestive of structure but not precise. If you want sharper UMAP, increase the library by pre-embedding a chunk of inference data and including it in the fit set.
