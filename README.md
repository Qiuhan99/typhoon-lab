# TYPHOON LAB

An interactive research archive for CHAMPI, SHANSHAN, YAGI, and KONG-REY. It displays archived storm tracks, matched TabPFN Base and R-ICL forecasts, and calibrated joint prediction regions.

## Quick Start

1. Choose a **Cyclone** and a 24, 48 or 72-hour window. The map and its timeline use one forecast issue at a time. CHAMPI opens on the paper case issued 21 October 2026 at 12 UTC.
2. The map starts with the **Adaptive Conformal Cone** for R-ICL at 67% nominal pointwise coverage. Open **Uncertainty** to select a calibrated model and 50%, 67%, 80%, 90%, or 95%. The panel gives coverage for the issued track, cone area and the calibration sample size at the selected lead. Procedural clouds are off by default.
3. Open **Model Insights** for same-issue model comparisons, or **Full Benchmark & Research Archive** for error by lead across archived issues. Inspecting a lead on the map opens the single-issue track.
4. Open **New storm data** to import timed observed centres from [HKO](https://www.weather.gov.hk/wxinfo/currwx/tc_list.xml) or observation JSON. Run inference in the local research runtime and load the resulting fixed-origin package with **Import JSON**.

## Calibration

The Base median and the archived R-ICL point forecast retain their paper coordinates. For the R-ICL distribution, the frozen second-stage TabPFN returns 203 conditional quantiles per coordinate. A lead-specific dependence model fitted on an earlier group of storms couples the marginals. Residual draws are added once to the Base median and mapped into along-track and cross-track coordinates.

The forecast map restores the short-lead storm-adaptive calibration from `b428a97`. Its point forecasts use earlier historical OOS errors in along-track and cross-track coordinates, with frozen scale settings and chronological calibration. Agency and time-series models use model-matched historical cone assets at the same issue. The [NHC experimental forecast cone](https://www.nhc.noaa.gov/experimental/cone/) is the geographic design reference. Coverage on this site refers to cyclone-centre locations at individual valid times.

Full Benchmark retains the conditional-distribution and track-aligned calibration studies. The [paired comparison CSV](conditional-cone-comparison.csv) covers four storms, individual leads and the 24, 48 and 72-hour windows. The [CHAMPI diagnostic](champi-cone-diagnosis.csv) reports scales, ranks, sample counts, cross-track widths and area by six-hour lead. Total areas are numerical spherical-projection unions.

At the selected lead, **Probability Guidance** integrates the conditional density over three approximately equal-area portions of the displayed local ellipse. Zone percentages use the full model probability scale. Finite grid tails and capped density cells are tracked separately. **Model Insights** pairs forecasts within the current issue and window. Paper Results and Full Benchmark retain their own evaluation scopes.

## Source and preview

The site runs in a browser with WebGL. It is static and is served from the repository root by GitHub Pages. To preview it locally, run `python3 -m http.server 8000` from this directory and open `http://127.0.0.1:8000/`.

The interface is in `index.html` and `assets/app.mjs`. The forecast and coastline assets are in `assets/`. The archive contains the issued and observed coordinates and geometry needed for the display. Across-issue benchmark summaries are derived from stored fixed-origin forecasts. JSON files imported through the interface are processed within the browser.

Forecast Discussion and the bulletin derive coastal proximity, motion and uncertainty from issued forecasts. The optional wind-radii layer uses observed ATCF or IBTrACS records at a matching fix. The public page can preview HKO XML and observation JSON in the browser. Run the frozen TabPFN pipeline through the local research runtime. HKO forecast positions and untimed plotting points are excluded from the observation input. Archived agency and time-series tracks are available through **Model Insights** where matched data exist.

## Data and attribution

- Reference observations include [NOAA IBTrACS](https://www.ncei.noaa.gov/products/international-best-track-archive), [UCAR Tropical Cyclone Guidance Project](https://hurricanes.ral.ucar.edu/realtime/), and [NOAA/CIRA RAMMB](https://rammb-data.cira.colostate.edu/tc_realtime/storm.asp?storm_identifier=wp292026). Case-level provenance and model labels are stored with the displayed archive.
- The geographic outline uses [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/).
- Three.js and OrbitControls are distributed under the MIT terms in `assets/vendor/LICENSE.txt`. The original site code and case data have their own applicable rights and attribution.
