# Tacoma Whale Tracker

A free map of recent whale sightings around Tacoma and Puget Sound. No app store, no account, no API key.

**Open it:** https://fewsimple9.github.io/whale-tracker/

- Map and list of reports from the last 7 days, newest first
- Filter by age and distance from Tacoma or from your location
- Optional alerts for new nearby reports while the app is open, or [while it is closed](#alerts-while-the-app-is-closed)
- Can be added to a phone's Home Screen
- Opens with a weak signal or none, showing the last sightings it loaded and when (map background tiles need a connection)

Dots show where people reported seeing whales. This is not GPS tracking.

## Put it on your phone (GitHub Pages)

1. Sign in at github.com and create a new **public** repository named `whale-tracker`.
2. Choose **uploading an existing file**, drag in all the files and folders from this folder, and commit.
3. Open **Settings → Pages**, set Source to **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute or two, open `https://YOUR-USERNAME.github.io/whale-tracker/` on your phone.
5. iPhone: Share → **Add to Home Screen**. Android: menu → **Add to Home screen**.

## Alerts while the app is closed

A scheduled GitHub job checks for new reports and sends them to the free [ntfy](https://ntfy.sh) app. By default you hear about reports from the last 3 hours within 10 miles of Tacoma.

1. Install **ntfy** on your phone and allow notifications.
2. In ntfy, subscribe to a topic with a long random name that nobody could guess, such as `whales-` followed by 20 random letters and numbers. Anyone who knows the name can read and send to it.
3. On GitHub, open the repository's **Settings → Secrets and variables → Actions**, choose **New repository secret**, name it `NTFY_TOPIC` and paste the topic name.
4. Open **Actions → Whale alerts → Run workflow**, tick **Only send a test alert** and run it. The test should reach your phone.

Optional settings, on the same GitHub page:

- Distance: a **variable** named `ALERT_MILES` (`0` means any distance).
- Another spot: **secrets** named `ALERT_LAT` and `ALERT_LNG`. This repository is public, so don't put your location in a file.

Things to know:

- Alerts are not instant. GitHub often starts scheduled jobs late and sometimes skips them.
- GitHub turns scheduled jobs off after 60 days without a change to the repository, and emails you. Turn it back on from the **Actions** tab.
- To stop alerts, delete the `NTFY_TOPIC` secret.

## Run it on this computer

```
python -m http.server 8765
```

Then open http://localhost:8765. Opening `index.html` by double-clicking is not supported.

## Version number

The version shows at the bottom of the page, under the sightings list, so you can tell which one a phone is running.

- Small change: 1.1 → 1.1.1
- Medium change: 1.1 → 1.2
- Big change: 1.x → 2.0

When you change it, edit both `VERSION` in `app.js` and the cache name (`whale-tracker-v…`) in `sw.js`. A test fails if they differ.

## Tests

With [Node.js](https://nodejs.org) 22 or newer, nothing to install:

```
node --test "tests/*.test.js"
```

GitHub also runs them on every pull request.

## Data and credits

- Sightings: [Acartia](https://acartia.io) data cooperative, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Each report names its provider.
- Map: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, drawn with [Leaflet](https://leafletjs.com) 1.9.4, included in `vendor/leaflet/` with its license.

Please watch whales responsibly: [Be Whale Wise](https://www.bewhalewise.org/).
