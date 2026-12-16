# dsh-job-watch

Progress, output rate and stall detection for every background job in [DeepSeek Harness](https://github.com/deepseek-ai), in the Web UI.

A long `npm install`, `git clone`, `pip install` or model download started with `run_in_background` is a black box: you get a job id and then nothing until it finishes. This plugin adds a **Jobs** tab next to *Chat / Trace / Stats* that answers two questions at a glance:

- **Is it moving?** — current output rate, plus a 60-second sparkline.
- **Is it hung?** — how long since the last sign of life, and a "no output" badge once that exceeds a threshold.

On top of that it can raise **alerts** (stalled / too slow / estimate too long), tell the AI about them on its next step, and optionally stop the job. Thresholds are editable in **Settings → Job watch**. See [Alerts and thresholds](#alerts-and-thresholds).

## How the rate is measured

DSH already exposes each job's cumulative output byte count. The plugin samples it once per second and takes the difference:

```
rate   = (bytes(t) - bytes(t-1)) / Δt          (averaged over the last 5 ticks)
idle   = now - last time bytes grew, status changed, or the progress label changed
stalled = status is running AND idle ≥ stallMs
```

No output parsing, no process inspection, no changes to the tools that start the job. It works for **any** background job, including ones whose output format this plugin has never seen.

## What it deliberately does not claim

The number is **output bytes**, not **downloaded bytes**. A `curl -s -o file` download prints nothing while it succeeds, so its rate legitimately reads `0 B/s` and it will eventually be flagged as "no output". That badge says *silent*, not *broken* — the panel and its tooltip say so too.

This is the honest trade: a fabricated progress bar for commands that report nothing would be worse than no bar.

## Install

```
dsh plugin add dsh-job-watch
```

**Restart DSH once after the first install.** The panel (client half) reloads with a page refresh, but the RPC service behind it (host half) is only registered on process start.

Installing from a local checkout instead of the registry: the Host resolves `@deepseek-ai/dsh-typert-protocol` from the package's real path, so run `npm install` inside the package directory once before installing it as a bundle.

```bash
cd dsh-job-watch && npm install
```

## Alerts and thresholds

Three rules run once per sample. **Each rule must be satisfied continuously**; a
single sample never fires one. That is deliberate: a two-second network dip or a
command that pauses to think looks exactly like a hang if you sample once.

| Rule | Fires when | Default threshold |
|---|---|---|
| `stalled` | running, and no new bytes / progress change for the whole window | 10 min (`stallAutoKillMs = 600000`) |
| `lowRate` | output rate collapsed relative to the job's own peak and stayed there for the whole window | peak ≥ 4 × 8 KiB/s, then under 8 KiB/s or 20% of that peak for 3 min |
| `slowEta` | progress fraction is parseable **and** the estimated remaining time exceeded the ceiling for the whole window | 30 min (`maxEtaMs = 1800000`) |

`slowEta` parses the job's progress label: `12/900`, `45%`, `3/8 pages`,
`3 of 8`, `1.2 GB / 4 GB`. The estimate is
`elapsed × (1 − fraction) / fraction`, i.e. the observed progress rate, not the
output-byte rate — a silent download moves no output bytes, so a byte-based
estimate would be infinite for exactly the jobs this rule exists for.

Each rule fires once per **sustained episode**: it re-arms as soon as the
condition clears, so a job that stalls, recovers and stalls again is reported a
second time — but not more often than one cooldown window after the previous
alert, so an oscillating job cannot flood the feed. The job's rule state is
dropped when it finishes or ages out of the job list.

**The low-rate rule is relative by default** (`relativeOnly = true`). An absolute
floor is meaningless for a job that was only ever slow: a script that prints one
short line per second runs at a healthy 60 B/s, and reporting that as "network
problem" is a false alarm. So the rule requires two facts before it speaks:

1. the job was once fast — its observed peak reached `4 × minRateBps`;
2. it has since collapsed — the current rate is below `minRateBps` **or** below
   20% of that peak — and the collapse held for `lowRateMs`.

Turn `relativeOnly` off in Settings → Job watch to restore the plain absolute
threshold (useful when every job you run is expected to be fast).

Because `lowRate` is measured on **output** bytes, a transfer that prints nothing
but keeps advancing its progress label can still look slow. If that is your usual
workload, set `minRateBps` to `0` (the rule is then disabled) and rely on
`stalled` + `slowEta`.

### When the world is uncooperative

- **A scheduler gap is not a stall.** If the host stops ticking for more than a
  minute (laptop sleep, a suspended VM, a long GC pause), the next tick rebases
  each surviving job's activity timestamp instead of reading the gap as silence.
  Without that, resuming the machine reports every running job as hung at once —
  and with auto-stop on, kills all of them.
- **The "was it fast?" reference is a rolling peak**, not a lifetime maximum: it
  looks back about two sustain windows. One early burst cannot define "normal"
  for the rest of a long download.
- **A failed auto-stop is retried** on later ticks while the job is still alive
  (up to 30 attempts), and the alert keeps the registry's error text.
- **Failures are visible.** A failing jobs service, an unreadable settings file
  or a refused stop is shown in the panel with the underlying error instead of
  an empty list or a silent no-op. A stop failure stays on screen for at least
  five seconds even though the panel polls once a second.
- **Stale alerts are not injected.** An alert older than 30 minutes stays in the
  panel; it is not fed to the model as if it described the present.

### Defaults

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `stallAutoKillMs` | `600000` (10 min) | 30 s – 24 h | silence before the stalled rule fires |
| `minRateBps` | `8192` (8 KiB/s) | 0 – 1 GiB/s | output-rate floor; `0` disables the rule |
| `lowRateMs` | `180000` (3 min) | 10 s – 1 h | sustain window for lowRate **and** slowEta |
| `maxEtaMs` | `1800000` (30 min) | 1 min – 7 d | estimated remaining time ceiling |
| `relativeOnly` | `true` | — | judge low rate against the job's own peak, not an absolute floor |
| `autoKillEnabled` | `false` | — | stop the job when a rule fires |
| `notifyEnabled` | `true` | — | tell the AI on its next step |

**Auto-stop is off by default.** The rate is *output* bytes, not *downloaded*
bytes (see above): a healthy `curl -s -o file` prints nothing and legitimately
looks identical to a dead transfer. Guessing wrong destroys work that was
almost done, so the default is "tell the AI, let it decide". Turn it on when
your jobs do report progress/output and a wrong stop is cheap.

**Notifying the AI is on by default.** It costs nothing when no rule fires, one
short message when one does, and it lets the agent decide whether to retry,
switch mirrors, or report the failure — instead of the user noticing an hour
later.

### Where the thresholds live

`~/.dsh/job-watch/settings.json`, written atomically (temporary file + rename)
so a crash cannot leave a half-written file. A missing file is the normal
first-run state: the defaults apply and no error is shown; the first Save
creates the file (and its directory). An unreadable or corrupt file falls back
to the defaults and is reported in the panel. Out-of-range or malformed values
are clamped to the range above, and the panel shows the normalized values back,
so you always see what was actually stored. The same thresholds are shown at the
top of the Jobs tab, and recent alerts appear there (highlighted) as they fire.

### How the AI is told

The host registers an `agent/pre-step` hook: on the next step of a session, every
alert not yet delivered to that session is appended as one compact user message
(job id, label, rule, the numbers, whether it was stopped, suggested action),
in the active Host language (Chinese or English).

- delivered **once per alert per session**;
- no pending alerts → the message list is returned untouched (no allocation, no
  behaviour change);
- the hook is wrapped in `try/catch` and falls back to the untouched decision, so
  a notification can never break a turn;
- if a profile has no `agent/pre-step` event (or the Host half never loads), the
  Jobs tab still shows the alerts — only the in-band notification is missing.
  This is the documented degradation.

## Config

The bundle patch row `job-watch` accepts:

| Field | Default | Range | Meaning |
|---|---|---|---|
| `pollMs` | `1000` | 250–10000 | sampling interval |
| `stallMs` | `30000` | 3000–600000 | silence before the "no output" **badge** (the alert threshold is `stallAutoKillMs`) |
| `historySeconds` | `120` | 30–600 | per-second samples retained per job |
| `settingsPath` | `~/.dsh/job-watch/settings.json` | — | override for the alert-thresholds file |
| `onlyQuantifiable` | `true` | boolean | list only jobs whose `progress` label parses into a fraction (`12/900`, `45%`, `3/8 pages`); jobs without one are hidden and counted |

```yaml
- insert:
    - id: job-watch
      name: dsh-job-watch
      config:
        pollMs: 1000
        stallMs: 60000
```

## Behaviour notes

- Only jobs with a **quantifiable progress label** are tracked and shown by default. Plain shell loops, silent downloads and other jobs that cannot report a fraction used to fill the table with rows that were almost always "no output" and drowned the useful ones. They are now skipped before tracking (so they raise no alerts either); the header reports how many were hidden (`已隐藏 N 个` / `hidden: N`). Jobs already being watched keep their row if their label later becomes unparseable. Set `onlyQuantifiable: false` in the bundle patch to restore the old list-everything behaviour.
- Job names are one-line tags: a multi-line command keeps its first line plus an
  ellipsis, long commands are cut to ~72 characters. Click the name to expand the
  full command (it is also in the tooltip); alerts quote the same short tag.
- Finished jobs stay visible for two minutes, then drop off; their alert state is dropped with them.
- **Stop** calls the job registry's kill path, so the owning agent still receives the normal completion notice. Auto-stop uses the same path, replayed with the caller that owns the job, and the reason names the rule that fired.
- Set `autoKillEnabled` from **Settings → Job watch**; the change applies on the next sample, without a restart.
- The sampler is a single in-memory `setInterval` that reads a registry listing; it does not read job output.
- If the profile has no `jobs` service, the tab says so instead of failing to load.

## License

MIT
