# dsh-job-watch

Progress, output rate and stall detection for every background job in [DeepSeek Harness](https://github.com/deepseek-ai), in the Web UI.

A long `npm install`, `git clone`, `pip install` or model download started with `run_in_background` is a black box: you get a job id and then nothing until it finishes. This plugin adds a **Jobs** tab next to *Chat / Trace / Stats* that answers two questions at a glance:

- **Is it moving?** — current output rate, plus a 60-second sparkline.
- **Is it hung?** — how long since the last sign of life, and a "no output" badge once that exceeds a threshold.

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

## Config

The bundle patch row `job-watch` accepts:

| Field | Default | Range | Meaning |
|---|---|---|---|
| `pollMs` | `1000` | 250–10000 | sampling interval |
| `stallMs` | `30000` | 3000–600000 | silence before "no output" |
| `historySeconds` | `120` | 30–600 | per-second samples retained per job |

```yaml
- insert:
    - id: job-watch
      name: dsh-job-watch
      config:
        pollMs: 1000
        stallMs: 60000
```

## Behaviour notes

- Finished jobs stay visible for two minutes, then drop off.
- **Stop** calls the job registry's kill path, so the owning agent still receives the normal completion notice.
- The sampler is a single in-memory `setInterval` that reads a registry listing; it does not read job output.
- If the profile has no `jobs` service, the tab says so instead of failing to load.

## License

MIT
