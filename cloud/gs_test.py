"""Tiny gsplat render on the GPU: builds/loads gsplat's CUDA kernels (used at image build time and as a setup check)."""
import torch
from gsplat.rendering import rasterization
d = "cuda"; n = 100
m = torch.randn(n, 3, device=d) * 0.3; q = torch.nn.functional.normalize(torch.randn(n, 4, device=d), dim=-1); s = torch.full((n, 3), 0.05, device=d)
o = torch.full((n,), 0.5, device=d); c = torch.rand(n, 3, device=d)
vm = torch.eye(4, device=d)[None]; vm[0, 2, 3] = 2.0; K = torch.tensor([[100., 0, 64], [0, 100., 64], [0, 0, 1]], device=d)[None]
r, a, i = rasterization(m, q, s, o, c, vm, K, 128, 128, sh_degree=None); print("gsplat ok", tuple(r.shape))
