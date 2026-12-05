# TYPHOON LAB

An interactive research archive for CHAMPI, SHANSHAN, YAGI, and KONG-REY. It displays archived storm tracks, matched TabPFN Base and R-ICL forecasts, and calibrated joint prediction regions.

## Quick Start

1. Choose a **Cyclone** and a 24, 48 or 72-hour window. The map and its timeline use one forecast issue at a time. CHAMPI opens on the paper case issued 21 October 2026 at 12 UTC.
2. Open **Uncertainty** for the storm-adaptive elliptical cone. Choose 67% or 90% pointwise coverage and see the score cohort and sample size at the selected node. Click a forecast dot to inspect local uncertainty. Procedural clouds are off by default.
3. Open **Model Insights** for same-issue model comparisons, or **Full Benchmark & Research Archive** for error by lead across archived issues. Inspecting a lead on the map opens the single-issue track.
4. Open **New storm data** to import timed observed centres from [HKO](https://www.weather.gov.hk/wxinfo/currwx/tc_list.xml) or observation JSON. Run inference in the local research runtime and load the resulting fixed-origin package with **Import JSON**.

## Calibration

Both TabPFN models retain the paper positions. Recent verified same-storm errors from leads up to 24 hours inform the along- and cross-track scales, which use historical, lead-specific error growth and shrinkage toward the motion-conditioned archive. Same-storm scores are used when the selected finite-sample rank is supported by at least six observations. Sparse leads use standardized scores from earlier, disjoint storms. The sidebar reports which cohort was used.

Coverage is pointwise for the cyclone centre. The reliability plot reports empirical coverage and uses the same valid-time observations for comparisons. The [calibration audit](paper-cone-calibration.csv) lists both models and all six-hour leads at 67% and 90%, including scales, cohort sizes, conformal ranks, axes, widths and areas. [Residual distribution audit](residual-distribution-audit.csv).

## Source and preview

The site runs in a browser with WebGL. It is static and is served from the repository root by GitHub Pages. To preview it locally, run `python3 -m http.server 8000` from this directory and open `http://127.0.0.1:8000/`.

The interface is in `index.html` and `assets/app.mjs`. The forecast and coastline assets are in `assets/`. The archive contains the issued and observed coordinates and geometry needed for the display. Across-issue benchmark summaries are derived from stored fixed-origin forecasts. JSON files imported through the interface are processed within the browser.

The public page can preview HKO XML and observation JSON in the browser. Run the frozen TabPFN pipeline through the local research runtime. HKO forecast positions and untimed plotting points are excluded from the observation input. Archived agency and time-series tracks are available through **Model Insights** where matched data exist.

## Data and attribution

- Reference observations include [NOAA IBTrACS](https://www.ncei.noaa.gov/products/international-best-track-archive), [UCAR Tropical Cyclone Guidance Project](https://hurricanes.ral.ucar.edu/realtime/), and [NOAA/CIRA RAMMB](https://rammb-data.cira.colostate.edu/tc_realtime/storm.asp?storm_identifier=wp292026). Case-level provenance and model labels are stored with the displayed archive.
- The geographic outline uses [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/).
- Three.js and OrbitControls are distributed under the MIT terms in `assets/vendor/LICENSE.txt`. The original site code and case data have their own applicable rights and attribution.
