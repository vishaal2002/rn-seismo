# Performance comparison: Example app, iOS simulator → Example app with the fixes, iOS simulator

**❌ 2 significant regressions** · 6 improved · 0 inconclusive · 3 with too few samples

| Verdict | Scope | Subject | Metric | Before p50 | After p50 | Δ | p-value | n |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 🔴 regressed | screen | OrderDetail | Dropped UI frames | 0.8% | 2.5% | +1.7% (+200%) | <0.001 | 13 → 14 |
| 🔴 regressed | screen | OrderDetail | Slowest render per visit | 82.7 ms | 95.7 ms | +13.0 ms (+16%) | <0.001 | 13 → 15 |
| 🟢 improved | screen | OrderDetail | Render time that changed nothing | 198 ms | 0.00 ms | −198 ms (−100%) | <0.001 | 13 → 15 |
| 🟢 improved | screen | OrderDetail | JS blocked time per visit | 371 ms | 102 ms | −269 ms (−73%) | <0.001 | 13 → 15 |
| 🟢 improved | screen | OrderDetail | Render time per visit | 294 ms | 110 ms | −184 ms (−63%) | <0.001 | 13 → 15 |
| 🟢 improved | screen | OrderDetail | Cold load (measured) | 1.12 s | 525 ms | −590 ms (−53%) | <0.001 | 13 → 15 |
| 🟢 improved | screen | OrderDetail | Worst JS freeze per visit | 190 ms | 119 ms | −71.1 ms (−37%) | <0.001 | 13 → 15 |
| 🟢 improved | endpoint | GET /banner | Request duration | 458 ms | 388 ms | −70.3 ms (−15%) | <0.001 | 13 → 15 |
| ⚪ too few samples | screen | OrderDetail | Slowest response to input | 385 ms | 588 ms | +202 ms (+53%) | n/a | 1 → 1 |
| ⚪ too few samples | screen | OrderDetail | Tap to ready | 1.12 s | 536 ms | −584 ms (−52%) | n/a | 1 → 1 |
| ⚪ too few samples | screen | Orders | Dropped UI frames | 0.0% | 3.3% | +3.3% | n/a | 6 → 2 |

## Prediction and result
- **OrderDetail** loads 590 ms sooner. Predicted: 579 ms, for: Start GET /suggestions sooner; Stop defeating memo on ItemRow; Break up or defer reconcileInventory; Memoize OrderSummary.

## Findings
- ✅ resolved: 199 ms of render time per visit on OrderDetail changed nothing
- ✅ resolved: OrderDetail takes 1.12 s to load

_Regressed/improved require a material change (absolute and relative floors) and p < 0.05 (Mann-Whitney U). "Inconclusive" means a material change that could be noise: record more runs._
