"""Print what this interpreter has (run in venv and gs-env). Usage: python tools/env_probe.py"""
import sys
print("python", sys.version.split()[0])
for m in ("torch", "torchvision", "transformers", "cv2", "numpy", "scipy", "pycolmap"):
    try:
        mod = __import__(m); print(m, getattr(mod, "__version__", "?"))
    except Exception as e:
        print(m, "MISSING", type(e).__name__)
try:
    import torch; print("cuda", torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else "")
except Exception: pass
try:
    import pycolmap; print("pycolmap has_cuda", getattr(pycolmap, "has_cuda", "?"))
    eo = pycolmap.FeatureExtractionOptions(); print("FeatureExtractionOptions attrs:", [a for a in dir(eo) if not a.startswith("_")][:30])
    try: print("sift attrs:", [a for a in dir(eo.sift) if not a.startswith("_")][:30])
    except Exception as e: print("no .sift:", e)
except Exception: pass
try:
    from transformers import Sam2Model, Sam2Processor, AutoModelForZeroShotObjectDetection  # noqa
    print("transformers has Sam2 + GroundingDINO")
except Exception as e:
    print("transformers missing Sam2/GDINO:", repr(e)[:200])
