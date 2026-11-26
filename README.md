# TYPHOON LAB

An interactive research archive for CHAMPI, SHANSHAN, YAGI, and KONG-REY. It displays archived storm tracks, matched TabPFN Base and residual-feedback forecasts, and calibrated joint prediction regions.

- **3D Exploration** replays individual forecast issues and rolling fixed-lead forecasts.
- **Scientific Analysis** shows matched forecast errors, available prediction regions, empirical coverage, and region area by nominal level.
- The paper, model comparison, and later archive views retain their own experiments and verification periods. Dates and times are UTC.

## Source and preview

The site runs in a browser with WebGL. It is static and is served from the repository root by GitHub Pages. To preview it locally, run `python3 -m http.server 8000` from this directory and open `http://127.0.0.1:8000/`.

The interface is in `index.html` and `assets/app.mjs`. The forecast and coastline assets are in `assets/`. The archive contains the issued and observed coordinates and geometry needed for the display. JSON files imported through the interface are processed within the browser.

## Data and attribution

- Reference observations include [NOAA IBTrACS](https://www.ncei.noaa.gov/products/international-best-track-archive), [UCAR Tropical Cyclone Guidance Project](https://hurricanes.ral.ucar.edu/realtime/), and [NOAA/CIRA RAMMB](https://rammb-data.cira.colostate.edu/tc_realtime/storm.asp?storm_identifier=wp292026). Case-level provenance and model labels are stored with the displayed archive.
- The geographic outline uses [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/).
- Three.js and OrbitControls are distributed under the MIT terms in `assets/vendor/LICENSE.txt`. The original site code and case data have their own applicable rights and attribution.
