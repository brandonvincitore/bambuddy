# H2D diagram artwork

The drawings in `frontend/public/img/h2d-diagram/` are by Bambu Lab. The artwork is omitted from this branch. Both themes use Readouts by default. To use a local copy of the illustration set, supply all four images at the indicated paths and build the frontend with `VITE_BAMBUDDY_H2D_DIAGRAM=1`.

- The front view uses the complete [Bambu Studio dark H2D thumbnail](https://github.com/bambulab/BambuStudio/blob/9d78c04efd9d0bb9354c1b7ee547a291c5d9f50e/resources/images/printer_thumbnail_h2d_dark.svg).
- The rear and toolhead views use the illustrations on PDF pages 8 and 9 of the [H2D Laser Full Combo Quick Start Guide](https://cdn1.bambulab.com/documentation/h2d/en/H2D_Laser_Full_Combo_20250305.pdf#page=8). The extracted paths omit the guide’s labels and callout lines.

| File | Source | SVG viewBox | PNG pixels | SVG line slices |
| --- | --- | --- | --- | --- |
| `front.png` | Bambu Studio | `0 0 198 223` | 594 × 669 | Entire file |
| `back.png` | Page 8 | `74 71 184 204` | 552 × 612 | `[31, 3679)` |
| `heads.png` | Page 9 | `84 30 104 149` | 416 × 596 | `[32, 436)`, `[699, 1244)` |
| `part.png` | Page 9 | `193 174 95 139` | 380 × 556 | `[436, 699)`, `[1244, 1583)` |

For each PDF page, run Poppler 24.02.0’s `pdftocairo -svg -f N -l N` with the input PDF and output SVG. The line slices above start at zero and exclude the end index. Line numbers can vary across Poppler versions. Wrap those paths in an SVG with the listed viewBox. Render each SVG to RGBA at the listed size with librsvg 2.58.0 and Cairo 1.18.0.

Preserve the margins and aspect ratios when replacing these images. The workspace positions its pins relative to the full viewBox. The front view has white strokes on transparency. The guide illustrations retain their dark outlines and pale fills. The workspace handles theme inversion.
