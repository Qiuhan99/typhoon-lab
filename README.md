# TYPHOON LAB

An interactive research archive for CHAMPI, SHANSHAN, YAGI, and KONG-REY. It displays archived storm tracks, matched TabPFN Base and R-ICL forecasts, and calibrated joint prediction regions.

## Quick Start

**Forecast mode** switches between a fixed-origin path and one rolling cycle at a time. CHAMPI includes 18 six-hour TabPFN refits using archived observations and mature earlier Base residuals. The replay uses observation valid times as availability proxies. The other storms can replay their stored issues.

1. Open [Typhoon Lab](https://qiuhan99.github.io/typhoon-lab/) and choose **Open forecast explorer**. Select a cyclone and use the timeline to compare Base, R-ICL and the observed track at the same valid time.
2. **Uncertainty Explorer** opens on the Adaptive Directional Fan. Switch to the probability field or conformal contours, or enable the sample layer. Choose a radius profile and forecast lead, then point at the map to read the local model probability mass.
3. Open **Model comparison** and choose an archived experiment. The **Other forecasts** list includes agency guidance, Chronos and Moirai where those tracks are available.
4. For a new cyclone, open **New storm data**, follow the [official HKO list](https://www.weather.gov.hk/wxinfo/currwx/tc_list.xml), and import the saved `hko_tctrack_####.xml` or an observation JSON file. Preview the analysed fixes and save the forecast input JSON. Open the local runtime and import the saved data there to run TabPFN when the latest three UTC six-hour fixes are consecutive. Open completed forecast packages with **Import JSON**.

R-ICL uses a second frozen TabPFN to learn historical out-of-sample forecast errors, then adds its prediction to the first-stage position forecast. In the CHAMPI study, mean position error fell from 178.89 to 168.59 km across 107 paired forecasts. Across the three other storms, mean 90% region area fell by 14.39%, with 51 of 57 positions covered by both methods.

The paper, model comparison, and later archive views use their own experiments and verification periods. Dates and times are UTC.

The three main views are **Path forecast**, **Model comparison**, and **Across forecasts**. Path forecast keeps a single issued trajectory in focus. Its case menu offers the chronological CHAMPI paper figure (21 Oct 2026, 12 UTC) and a labelled selected improvement example (23 Oct, 00 UTC). Both the mean error over the shown forecast and the current-node error remain visible, with +24/+48/+72 h shortcuts. The selected example's selection rule is disclosed.

Model comparison inherits the selected paper issue, forecast window, and timeline position when a matching archive exists. The CHAMPI raw-coordinate comparison uses identical Base and R-ICL coordinates at matched issue, valid time and lead. An inline notice explains when the comparison uses a separate CV experiment or when no same-issue archive exists. Other models are scored on their common verified sample. Later CHAMPI tracks are under **Additional archives**.

Across forecasts replaces the former standalone rolling-scatter entry. It shows all paired paper predictions as an error-versus-lead curve, a signed percentage error-reduction chart, and a table with sample sizes for all 6–72 h leads. Select a lead and choose **Inspect on map** to open its fixed-lead endpoint diagnostic; return to the charts or the saved path case at any time. Positive reductions mean lower error; negative reductions remain visible. The overview includes all four storms. Counts vary by lead, and predictions from different issues may verify against overlapping targets; the results are descriptive archived evidence.

For CHAMPI, all 107 paired paper predictions have mean error 178.89 → 168.59 km (5.76% reduction). At +60 h, the nine-issue mean is 273.37 → 238.11 km (12.90%). The +6 h archive has nine positions, with mean error 27.86 → 27.31 km, valid 19 Oct 06 UTC through 23 Oct 12 UTC; +12 h is 64.23 → 65.93 km. Shorter leads are different evaluation tasks. Archived issue gaps are 6, 12 or 24 h; each diagnostic point retains its own actual issue and valid time.

**Forecast window from issue time** limits the map, timeline, verifying track and statistics to selected archived leads. The full forecast remains the default and can be restored; exports retain the complete original case. The paper summary has an independent scope. There are no archived 3 h predictions, so that option is disabled. Timeline interaction uses actual stored nodes.

The directional fan starts from an earlier node in the same forecast. Its asymmetric annular sectors use 2,000 paired AT/CT residual draws weighted by forecast speed, heading and turn. Calibration applies the same sector and target-centered radius to each earlier case. At unsupported coverage levels the map labels the model probability fan. Model probability mass is the KDE integral over the displayed region. Historical valid times serve as the archive availability proxy.

The directional fan tries 50%, 70% and 90% of the full KDE mass within the radius budget. When the budget limits those targets, the outer edge can show the maximum admissible mass. The reference budget is 500 km at +72 h. Lead-by-lead results in **Across forecasts** are grouped by evaluation cohort and pair Base with R-ICL at the same issue, valid time and lead. [Residual distribution audit](residual-distribution-audit.csv).

## Source and preview

The site runs in a browser with WebGL. It is static and is served from the repository root by GitHub Pages. To preview it locally, run `python3 -m http.server 8000` from this directory and open `http://127.0.0.1:8000/`.

The interface is in `index.html` and `assets/app.mjs`. The forecast and coastline assets are in `assets/`. The archive contains the issued and observed coordinates and geometry needed for the display. Across-issue summaries and fixed-lead views are derived in the browser without changing these assets. JSON files imported through the interface are processed within the browser.

The public page can preview HKO XML and observation JSON in the browser. Run the frozen TabPFN pipeline through the local research runtime. HKO forecast positions and untimed plotting points are excluded from the observation input. Archived agency and time-series tracks are available through **Model comparison** where matched data exist.

## Data and attribution

- Reference observations include [NOAA IBTrACS](https://www.ncei.noaa.gov/products/international-best-track-archive), [UCAR Tropical Cyclone Guidance Project](https://hurricanes.ral.ucar.edu/realtime/), and [NOAA/CIRA RAMMB](https://rammb-data.cira.colostate.edu/tc_realtime/storm.asp?storm_identifier=wp292026). Case-level provenance and model labels are stored with the displayed archive.
- The geographic outline uses [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/).
- Three.js and OrbitControls are distributed under the MIT terms in `assets/vendor/LICENSE.txt`. The original site code and case data have their own applicable rights and attribution.
