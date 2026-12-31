# Homebase

A self-hosted home hub that runs on your own PC. It records a clip whenever your Ring cameras see motion or someone rings the bell, keeps the clips on your own PC, and
sends alerts to your phone. Optionally tags what was in each clip (raccoon, package, person, ...) and adds buttons for
an iRobot Roomba.

> Unofficial. Not affiliated with or endorsed by Ring, Amazon or iRobot. It uses the community
> [ring-client-api](https://github.com/dgreif/ring) and [dorita980](https://github.com/koalazak/dorita980) libraries,
> which can break when Ring or iRobot change their services.

## What you get

- A clip for every motion event and doorbell press, from every camera on the account
- A phone web app (installable) with clips by day, live view with talk, and battery and signal for each camera
- A push alert straight away, then an updated one saying what was seen, if detection is installed
- Optional Roomba controls: status, start, pause, dock, find, and a favorite clean

## How it fits together

```mermaid
flowchart LR
  Ring[(Ring cloud)] -- motion / ding / video --> Rec[record.js<br/>recorder]
  Rec -- clip.mp4 --> Clips[(clips/)]
  Rec -. optional .-> Detect[analyze.py<br/>YOLO-World]
  Detect -- labels, thumbnail --> Clips
  Rec -- push alert --> Phone
  Server[server.js<br/>127.0.0.1 only] --- Clips
  Phone -- Tailscale serve, HTTPS --> Server
  Server -. optional, local network .-> Roomba
```

More diagrams: [docs/architecture.md](docs/architecture.md).

## Requirements

- Node.js 22.19+ (24 and 26 work too) with npm 12.2+ (`npm install -g npm@latest`), which applies the fix in `patches/`.
  ffmpeg comes with the npm install.
- A Ring account with at least one camera or doorbell
- [Tailscale](https://tailscale.com) on the PC and your phone, to reach the app and get push alerts away from home.
  Web push needs HTTPS, and `tailscale serve` provides it.

## Setup

1. Install:

   ```sh
   npm install
   ```

2. Get a Ring refresh token (you sign in and enter your 2FA code). Save only the token it prints into `token.txt`:

   ```sh
   npx -p ring-client-api ring-auth-cli
   ```

   Ring replaces the token every time the app signs in, and the app saves the new one, so you only do this once.

3. Copy `config.example.json` to `config.json` and fill it in:

   | Field | What to put |
   |---|---|
   | `host` | Your PC's Tailscale name, e.g. `doorbell.example.ts.net` |
   | `port` | The local port, e.g. `3000` |
   | `vacuum` | Remove the whole section if you have no Roomba, or to add it in the app instead. See [Roomba](#roomba-optional). |

4. Share the app on your tailnet (not the internet):

   ```sh
   tailscale serve --bg 3000
   ```

5. Start it:

   ```sh
   npm start
   ```

   Open `https://<host>` on your phone and allow notifications. On iPhone, add it to the Home Screen first: iOS only
   allows web push from installed web apps.

### Start with Windows (optional)

`start-recorder.vbs` starts `tray.ps1`, which runs the recorder with a tray icon and no console window. To start it at
sign-in, put a shortcut to `start-recorder.vbs` in `shell:startup`.

## Detection (optional)

Without detection the app records and alerts as usual, but clips get no labels. To turn it on, create a Python
virtual environment named `.venv` in this folder and install Ultralytics:

```sh
# Windows
py -m venv .venv
.venv\Scripts\pip install ultralytics

# macOS / Linux
python3 -m venv .venv
.venv/bin/pip install ultralytics
```

Restart the app. The first clip downloads the YOLO-World model into `models/`. The words it looks for are in
`labels.json`, highest priority first.

### Teaching it your porch

Every camera's view is different, so the detector learns from your corrections:

- **Correct a clip:** open it and tap what is really in it. Each correction re-scores every clip you have labeled
  and keeps any cutoffs (how sure, how much movement) that make fewer mistakes. A label is tuned once you have
  labeled 3 clips showing it.
- **Add a label:** type it under the labels ("mail carrier", "deer"). YOLO-World works from words, so it looks for
  the new label from the next clip, with no training.
- **Draw boxes:** on a clip, tap **Draw boxes**. The model's boxes for each second are already drawn; tap one to
  relabel or delete it, drag to add one. Boxes are saved for training the model on your footage later; the app does
  not train yet.
- **See how it is doing:** `.venv/Scripts/python score.py clips` (macOS/Linux: `.venv/bin/python`) prints the hits,
  false alarms and misses for each label.

All of this is kept in `clips/` with your recordings: `labels.json`, `detector.json`, `boxes/` and
`score-cache.json`.

**License note:** Ultralytics is AGPL-3.0, while this project is MIT. `analyze.py` only runs when you install
Ultralytics yourself. If you distribute or offer a service built on the two together, check what the AGPL asks of you.

## Roomba (optional)

Set the robot up in the iRobot app, then close that app. In Homebase open **Devices**, tap **Sign in to iRobot** and
use your iRobot account. Homebase gets each robot's local password from iRobot, finds the robots on your network, and
saves the ones that answer in `vacuums.json` (gitignored: anyone with it can control your robot). It also brings
in each robot's past cleans. Your iRobot email and password are sent to iRobot once and never saved. Signing in again
updates a robot whose IP changed. The sign-in uses
iRobot's unofficial app interface, US accounts only, so iRobot can break it; robots already added keep working.

You can also put one robot in the `vacuum` section of `config.json`, the only place for the optional `favorite`. To get
its BLID and password without an account, run this with the robot on its dock, then hold the HOME button for a few
seconds until it plays a tone:

```sh
npx -p dorita980 get-roomba-password <robot ip>
```

The robot accepts one local connection at a time, so the app connects only for each request.

**Cleaning stats:** every 15 minutes Homebase reads each robot's totals and logs new cleans as finished, failed or
cancelled in `vacuum-history.json` (gitignored). Devices shows the totals and the last 12 weeks.

## Google TV (optional)

Works with Google TV and Android TV devices (tested on a Chromecast with Google TV HD) over the same local protocol the
Google TV phone remote uses. Put the TV's IP in the `tv` section of `config.json` (give it a fixed address in your
router), and list the app shortcuts you want under `apps`. Then pair once: `POST /api/tv/pair` makes the TV show a PIN,
and `POST /api/tv/pair/<PIN>` finishes. The pairing certificate is saved to `tv.json`, which is gitignored: anyone with
it can control your TV.

## Weather and calendar (optional)

The `weather` section shows now and the next 5 days from [Open-Meteo](https://open-meteo.com) (free, no account).
To change the place, tap **Change** on the weather card and enter a US ZIP code; it is saved in `weather.json`
(gitignored) and used by every screen.
The `calendar` section shows the next 7 days of one calendar, read-only, from its secret iCal address. That address
lets anyone read the calendar, which is why it lives only in gitignored `config.json`. Both are fetched by the server
at most every 15 minutes.

## Security and privacy

- The server listens on `127.0.0.1` only, and it refuses other host names and cross-site writes. There is no login:
  anyone on your tailnet can open it, so use `tailscale serve`, never `tailscale funnel`.
- Clips and secrets stay on your PC. `token.txt`, `config.json`, `push.json`, `tv.json` and `clips/` are gitignored. Never
  commit them.

## Tests

```sh
npm test
.venv/Scripts/python -m unittest test_analyze   # detection, if installed (macOS/Linux: .venv/bin/python)
```

## License

[MIT](LICENSE)
