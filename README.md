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

A scheduled GitHub job checks for new reports and sends them to the app as push notifications. No other app or account is needed.

1. Put the app on your Home Screen and open it from there. On iPhone this is required: in Safari, Share → **Add to Home Screen**.
2. Pick a distance under **Within**, and tap **Use my location** if you want distances from where you are.
3. At the bottom of the list, tap **Alerts when the app is closed**, then **Get my setup code**, allow notifications and copy the code.
4. On GitHub, open the repository's **Settings → Secrets and variables → Actions**, choose **New repository secret**, name it `PUSH_SETUP` and paste the code.
5. Open **Actions → Whale alerts → Run workflow**, tick **Only send a test alert** and run it. The test should reach your phone.

The code holds your phone's push address, a signing key and your spot, so keep it in the secret only. To change the distance or spot, make a new code and replace the secret. To stop alerts, delete the secret.

Things to know:

- Alerts cover reports from the last 3 hours, at most 3 per check, each sent once.
- Alerts are not instant. GitHub often starts scheduled jobs late and sometimes skips them.
- GitHub turns scheduled jobs off after 60 days without a change to the repository, and emails you. Turn it back on from the **Actions** tab.
- If the check says the phone no longer accepts alerts, make a new code.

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
