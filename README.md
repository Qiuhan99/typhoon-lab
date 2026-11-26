# TYPHOON LAB

An interactive research archive for CHAMPI, SHANSHAN, YAGI, and KONG-REY. It displays archived storm tracks, matched TabPFN Base and residual-feedback forecasts, and calibrated joint prediction regions.

## Quick Start

1. Open [Typhoon Lab](https://qiuhan99.github.io/typhoon-lab/) and choose **Open forecast explorer**. Select a cyclone and use the timeline to compare Base, R-ICL and the observed track at the same valid time.
2. In **Conformal Regions**, select **Adaptive forecast-point fan** to see regions whose opening and radius are calibrated using earlier matched errors. The bright white dot is the verifying observation for the selected time. **Scientific Analysis** shows coverage, mean region area and matched errors.
3. Open **Verified model comparison** and choose an archived experiment. The **Other forecasts** list includes agency guidance, Chronos and Moirai where those tracks are available.
4. To display another storm, use **Import JSON** with an issued forecast package. To generate a forecast from raw fixes, run the local research runtime and use **Forecast from observations**. Its input is a JSON file with a storm ID and at least three consecutive six-hour fixes, including UTC valid and availability times, latitude and longitude. The site’s Quick Start provides a downloadable example.

R-ICL uses a second frozen TabPFN to learn historical out-of-sample forecast errors, then adds its prediction to the first-stage position forecast. In the CHAMPI study, mean position error fell from 178.89 to 168.59 km across 107 paired forecasts. Across the three other storms, mean 90% region area fell by 14.39%, with 51 of 57 positions covered by both methods.

The paper, model comparison, and later archive views use their own experiments and verification periods. Dates and times are UTC.

## Source and preview

The site runs in a browser with WebGL. It is static and is served from the repository root by GitHub Pages. To preview it locally, run `python3 -m http.server 8000` from this directory and open `http://127.0.0.1:8000/`.

The interface is in `index.html` and `assets/app.mjs`. The forecast and coastline assets are in `assets/`. The archive contains the issued and observed coordinates and geometry needed for the display. JSON files imported through the interface are processed within the browser.

To display a new storm, use **Import JSON** with the forecast package from the local research runtime. Computation from raw observations requires that runtime and its frozen TabPFN assets. Archived agency and time-series tracks are available through **Verified model comparison** where matched data exist.

## Data and attribution

- Reference observations include [NOAA IBTrACS](https://www.ncei.noaa.gov/products/international-best-track-archive), [UCAR Tropical Cyclone Guidance Project](https://hurricanes.ral.ucar.edu/realtime/), and [NOAA/CIRA RAMMB](https://rammb-data.cira.colostate.edu/tc_realtime/storm.asp?storm_identifier=wp292026). Case-level provenance and model labels are stored with the displayed archive.
- The geographic outline uses [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/).
- Three.js and OrbitControls are distributed under the MIT terms in `assets/vendor/LICENSE.txt`. The original site code and case data have their own applicable rights and attribution.
