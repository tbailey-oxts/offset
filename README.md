# Offset

Measure a lever arm with a phone: record the phone's accelerometer and gyroscope while it is carried from one point to another (for example an INS to a GNSS antenna) and work out the offset between them (X right, Y forward, Z up, in mm). Working name.

Live: https://tbailey-oxts.github.io/offset/

## How it works

1. **Start hold (2 s still)**: gravity direction and gyro bias are measured; the start attitude defines the world frame (Y = top of the phone, flattened to horizontal).
2. **Orientation**: the bias-corrected gyro is integrated so accelerations are rotated into the world frame while the phone turns.
3. **Holds**: every still pause (and the end) resets velocity to zero and re-anchors tilt from gravity, so drift can't build up across the whole move.
4. **Loop mode**: go out to one or more points and back to the exact start; the closing gap is drift and is removed. Survey mode measures up to 3 points in one loop.
5. **Sensor calibration**: six faces plus two full turns measure the phone's own accelerometer and gyro scale errors, which are then corrected in every measurement.
6. **Sessions**: repeat a measurement and get the mean with a suggested accuracy (spread between runs plus a systematic allowance).

## Files

- `processing.js`: calibration, orientation, integration, drift correction, loop closure
- `sensorcal.js`, `calui.js`: sensor calibration fit and its guided routine
- `session.js`: statistics for repeated runs
- `capture.js`: native bridge, Generic Sensor API, `devicemotion` fallback
- `app.js`, `index.html`, `style.css`, `viz.js`: UI and 3D path view
- `contribute.js`, `worker/`: optional upload of runs to a Cloudflare Worker + D1 database
- `tests/test.html`: synthetic tests (serve the folder and open it); `tests/dataset.html` re-scores uploaded runs
- `hardware/cradles/`: 3D-printable phone cradles (OpenSCAD)

## Guided setup

On first launch Offset asks for **Guided setup** or **Advanced** (remembered; a small link in each switches). Guided is a full-screen walkthrough that uses the same capture and processing as Advanced in loop mode: with the phone in its cradle on the INS (top of the phone along the INS X arrow), drag the arrow round the dial to point at the front of the vehicle (for now only the four square directions: OXTS software needs extra features for a vehicle that is not square to the INS; `SNAP_DEG` in guided.js below 45 allows any whole degree again). The dial is a simple 3D picture drawn as if seen through the phone's screen (SVG, no 3D library, works offline): the INS with the phone in its bumpers, a faint car with two axles and wheels, and a red front arrow, which turn together as you drag round the circle. It follows the phone's tilt live from the accelerometer, smoothed (~0.4 s), so with the INS on its side it is drawn as you see it; the arrow stays where you put it on the screen (a gyro-driven version, which kept the car fixed in the world as the phone turned, was too jittery and is off). Any end of a touch, or a second without movement, hands the picture back to the sensors. A line under the dial says whether the motion sensors are live. If that is hard to judge, "Point the phone instead" opens a how-to screen (car from above, phone square to the axles), then reads the cradle position, has you lay the phone flat with its top towards the front of the vehicle, and works the direction out from the gyro turn in between. A link under the dial switches to the simpler v0.28 look (circle, phone outline, arrow) and back; the choice is kept (`offsetDialStyle`). "Start again" is always at the bottom of the Guided screens (asks first if runs would be lost), and the Android update notice shows in Guided too. The direction is kept in phone (INS-fixed) axes; each run keeps its gravity direction. On export the level-frame results are turned into INS axes by the measured tilt (also a small correction for a flat INS that is not quite level: 2° over 1 m is 35 mm), and `.vat` gets the vehicle's heading, pitch and roll relative to the INS, assuming the vehicle stood level (the vehicle's front and down are each snapped to the nearest INS axis, so all three are multiples of 90°; `.vaa` heading 5°). For an INS on its side `.att` also carries the antenna baseline's steep pitch in INS axes. The antenna wording on the Done screen stays in the vehicle's own axes. then pick 1 or 2 antennas, seat the phone in the INS cradle, then for each run hold still, move to each antenna and hold still, and bring it back to the cradle. The run stops by itself once the phone has rested ~2 s back at the cradle after every antenna hold (a small Stop button is the fallback). A run that fails or has poor quality or loop closure is redone, not counted. Runs are kept in their own session (`offsetGuidedSession`). One good run is usually enough: its own accuracy estimate, ±√(80² + (0.4 × loop gap)²) mm, must be within 150 mm for one antenna or 200 mm for two (fitted on 8 scored loop runs, all covered). A two-antenna loop that misses by more than the usual 150 mm is still accepted when its estimate is within 200 mm; a tilted or turned return always means a redo. If not, a second run must agree within 50 mm; from a third run the session statistics decide, and after 5 good runs it shows the honest accuracy and offers to export anyway. "Confirm with another run" on the Done screen adds a check run, which catches a hold at the wrong spot that no single run can see. The Done screen lists each antenna in plain words and saves `mobile.zip` automatically.

## Export to OXTS

In the session panel, **Export OXTS config** turns measured points into an OXTS NAVconfig `mobile.*` set, downloaded as `mobile.zip`. Assign each point a role (primary antenna, secondary antenna, rear axle, front axle) and the app writes the files, converted from Offset's frame (X right, Y forward, Z up) to INS axes (X forward, Y right, Z down), in metres:

- `mobile.gap` / `mobile.gpa`: primary antenna position and accuracy
- `mobile.att` / `mobile.ata`: secondary antenna heading and pitch accuracy (only with a secondary antenna)
- `mobile.vat` / `mobile.vaa`: vehicle attitude (0,0,0) and its accuracy
- `mobile.nsp` / `mobile.nsa`: rear axle point and accuracy; `mobile.nvsp` / `mobile.nvsa`: midpoint of rear and front axle (only with those points)

Caveat: the antenna separation is not stored in a file. The app shows it; type it into NAVconfig's Secondary Antenna page, ideally tape-measured to within ±5 mm, because OXTS needs that accuracy. This assumes the phone started seated on the INS, square to it.

On Android the zip is saved to `Download/Offset/`. With the phone on adb (USB or wireless; adb from PATH or the `adb.exe` in an unzipped scrcpy folder), `.\tools\pull-oxts.ps1` watches the phone: each new export is copied into a timestamped folder under `runs\`, together with a copy of the template `mobile.cfg` kept next to the script, whose `-blength` line is set to the measured antenna separation (recovered from `mobile.ata`). `-Once` imports the newest export and exits; `-Connect <ip:port>` connects (and reconnects) first.

## Android app

A native wrapper (WebView around the same web files plus a full-rate sensor bridge) lives in `android/`. Browsers round sensor data and cap it at about 55 Hz; the app records full-rate, unrounded data.

- Download the APK: https://github.com/tbailey-oxts/offset/releases/tag/android-latest
- On the phone, allow **Install unknown apps** for your browser or file manager, then open the APK.
- Built by GitHub Actions (`.github/workflows/android.yml`) on every push that touches the web files or `android/`.

Use **Download raw data (CSV)** on the phone and **Load CSV** on a desktop browser to replay recordings.
