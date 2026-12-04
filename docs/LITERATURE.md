# Literature register

Label meanings: PUBLISHED = the paper or repo was opened and the claim is as stated there; HYPOTHESIS = ours; VERIFIED = backed by an experiment ID, commit hash and config hash. Searched 2026-11-23. Not finding soft-matte supervision in these papers is NOT proof that nothing exists (Q-007).

| ID | Paper | What it shows | Relevance | Label | Read depth | Link |
| --- | --- | --- | --- | --- | --- | --- |
| L-001 | Noise Guided Splatting | False transparency in opaque objects; alpha-consistency loss against binary MVAnet masks; DTU, OmniObject3D | Prior art for binary-mask alpha loss | PUBLISHED | abstract + page | https://arxiv.org/abs/2510.15736 |
| L-002 | MaRO-GS | Object-only 3DGS from inconsistent masks; silhouette-aligned loss; LERF-Mask | Prior art for mask-robust object reconstruction | PUBLISHED | abstract + page | https://arxiv.org/abs/2610.06472 |
| L-003 | Probabilistic 2DGS single-object | Continuous YOLO/SAM probabilities, pruning, about 1/10 the Gaussians | Prior art for soft probabilities (from segmentation, not matting); memory evidence | PUBLISHED | abstract + page | https://arxiv.org/abs/2603.14316 |
| L-004 | RefineSplat | Alpha consistency loss (Eq. 12 in the PDF; the abstract page does not mention it) | Prior art | PUBLISHED, PDF snippet only | snippet | https://arxiv.org/pdf/2611.10379 |
| L-005 | CLM | 59 parameters per Gaussian; model state N x 59 x 4 x 4 bytes | Memory arithmetic | PUBLISHED | html | https://arxiv.org/html/2511.04951v1 |
| L-006 | MatAnyone 2 | Human video matting with a learned quality evaluator | Fallback matting candidate (human-focused) | PUBLISHED | page | https://openaccess.thecvf.com/content/CVPR2026/html/Yang_MatAnyone_2_Scaling_Video_Matting_via_a_Learned_Quality_Evaluator_CVPR_2026_paper.html |
| L-007 | 4DGS candidates: 4D-GS, GauFRe, MoSca, RoDyGS, native 4DGS, Splatography, GenMOJO | Phase 7 options; mask support unverified | Phase 7 | PUBLISHED (existence only) | links in Phase 0 assessment, section 6 | n/a |
| L-008 | Opacity radiance fields for fuzzy objects (arXiv 2104.01772) | Fuzzy-object opacity modelling | Prior art for soft alpha in radiance fields | PUBLISHED | listed in Phase 0 search | https://arxiv.org/abs/2104.01772 |

Also seen in the Phase 0 search, not yet entered with links: GS-Scale, Gaussians on a Diet, Faster-GS (memory-efficient 3DGS). Add ID and link when opened.

Vendor claims (CorridorKey README) are not literature. They are listed in DEPENDENCIES.md and tested by E-001.
