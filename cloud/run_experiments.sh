#!/usr/bin/env bash
# Baselines + alpha loss + pruning on the E-006 alpha dataset (same 15k steps, seed 42, every-8th held-out split as Brush).
set -e; source ~/gs/bin/activate; cd "$(dirname "$0")"
D=${1:-$HOME/data/e006_alpha}; O=${2:-$HOME/out}
python gsplat_train.py "$D" "$O/g_plain_a0"   --alpha-w 0.0
python gsplat_train.py "$D" "$O/g_alpha_a01"  --alpha-w 0.1
python gsplat_train.py "$D" "$O/g_alpha_a1"   --alpha-w 1.0
python gsplat_train.py "$D" "$O/g_prune30"    --alpha-w 0.1 --prune-frac 0.3
python gsplat_train.py "$D" "$O/g_prune50"    --alpha-w 0.1 --prune-frac 0.5
echo "compare $O/*/metrics.json with experiments/E-007/results.md (Brush: core 23.67 dB, 112k splats)"
