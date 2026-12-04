import pycolmap, sys
print("pycolmap", pycolmap.__version__, "has_cuda", getattr(pycolmap, "has_cuda", None))
names = [n for n in dir(pycolmap) if any(t in n.lower() for t in ("global", "glomap", "mapp", "calib", "feature", "match", "aliked", "loma", "lightglue", "extract", "onnx"))]
print("relevant names:", ", ".join(sorted(names)))
for cls in ("FeatureExtractionOptions", "GlobalMapperOptions", "FeatureMatchingOptions", "SiftExtractionOptions"):
    c = getattr(pycolmap, cls, None)
    if c is not None:
        print(cls, "->", [a for a in dir(c) if not a.startswith("_")][:60])
