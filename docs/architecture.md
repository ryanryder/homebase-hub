# Homebase architecture

One Node process on your PC. Every device or service is optional: without its section in `config.json`, its routes
answer 404 and its card hides itself. Roombas can also be added on the Devices page, which keeps them in `vacuums.json`.

## Components

```mermaid
flowchart LR
  subgraph Screens
    Page[Phone / tablet / PC<br/>public/index.html]
  end
  subgraph PC[Your PC]
    Server[server.js<br/>127.0.0.1, host + origin guard]
    Rec[record.js + recorder.js]
    Tv[tv.js + cast.js]
    Vac[vacuum.js]
    IR[irobot.js]
    Hist[history.js]
    Wx[weather.js]
    Cal[calendar.js]
    Push[push.js]
    Detect[analyze.py, optional]
    Clips[(clips/)]
    Secrets[(gitignored: config.json, token.txt,<br/>push.json, tv.json, weather.json, vacuums.json,<br/>vacuum-history.json)]
  end
  Page -- Tailscale serve, HTTPS --> Server
  Server --> Clips & Tv & Vac & Wx & Cal
  Ring[(Ring cloud)] -- events, video --> Rec --> Clips
  Rec --> Detect
  Rec --> Push -- web push --> Page
  Tv -- one open connection, TLS 6466 --> GTV[Google TV]
  Tv -- what is playing: Cast, TLS 8009, read-only --> GTV
  Vac -- one connection per request --> Roomba[Each Roomba]
  Vac -- every 15 min: new cleans --> Hist
  Vac -- adding a Roomba, past cleans --> IR
  IR -- sign-in, not saved --> Cloud[(iRobot cloud)]
  IR -- UDP 5678, finds the IP --> Roomba
  Wx -- at most every 15 min --> OM[(Open-Meteo)]
  Cal -- at most every 15 min --> ICS[(iCal address)]
```

## A TV button press

```mermaid
sequenceDiagram
  participant P as Page
  participant S as server.js
  participant T as tv.js
  participant L as androidtv-remote (patched)
  participant G as Google TV
  G->>L: configure, then power report
  L->>T: powered
  Note over T: wait 1 s, then live
  P->>S: POST /api/tv/key/home
  S->>T: key('home')
  T->>L: sendKey
  L->>G: Home
  G--xL: connection drops
  L->>T: closed
  Note over T: not live: a press waits for the reconnect
  L->>G: reconnects with an empty read buffer
```

`patches/` holds our fix to `@kud/androidtv-remote` 0.1.2, which npm (12.2+) applies on install. Unpatched, a message
over 127 bytes, or two arriving together, stops it from reading anything until the app restarts.

## A motion clip

```mermaid
flowchart LR
  E[Motion or doorbell press] --> C[Record 30 s] --> R[Repair the file] --> A[Detect, if installed]
  E --> N1[Alert]
  A -- something recognized --> N2[Follow-up alert naming it]
```
