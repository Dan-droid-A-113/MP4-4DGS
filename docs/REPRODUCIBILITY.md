# Reproducibility checklist

Copy this block into each experiment record and tick it before a result is called VERIFIED.

- [ ] Seeds fixed and recorded (CorridorKey `--seed`, training seed)
- [ ] Matting windows explicit (`--hann_chunk`, `--hann_stride`), never auto
- [ ] Lockfiles committed (`pip freeze` per environment)
- [ ] Dataset hashes recorded (clips, derived clips, pose sets)
- [ ] GPU, driver, CUDA version logged (`logs/env.json`)
- [ ] Commit hash of this repo recorded (or upstream baseline hashes if no git)
- [ ] Metrics script version recorded
- [ ] Raw outputs archived (alpha/fg EXR, logs, VRAM samples)

Upstream baseline: `docs/UPSTREAM_BASELINE.sha256` lists SHA-256 of every file copied from the CorridorKey folder before any change. `.gitignore` is the one upstream file we appended to; everything else upstream is unchanged. Check with:

```
cd ck-3dgs-work
sha256sum -c docs/UPSTREAM_BASELINE.sha256     (Git Bash or WSL)
```
