# Tacoma Whale Tracker

A free map of recent whale sightings around Tacoma and Puget Sound. No app store, no account, no API key.

**Open it:** https://fewsimple9.github.io/whale-tracker/

- Map and list of reports from the last 7 days, newest first
- Filter by age and distance from Tacoma or from your location
- Optional push alerts for new nearby reports, even while the app is closed ([one-time setup](#alerts))
- Can be added to a phone's Home Screen
- Opens with a weak signal or none, showing the last sightings it loaded and when (map background tiles need a connection)

Dots show where people reported seeing whales. This is not GPS tracking.

## Put it on your phone (GitHub Pages)

1. Sign in at github.com and create a new **public** repository named `whale-tracker`.
2. Choose **uploading an existing file**, drag in all the files and folders from this folder, and commit.
3. Open **Settings → Pages**, set Source to **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute or two, open `https://YOUR-USERNAME.github.io/whale-tracker/` on your phone.
5. iPhone: Share → **Add to Home Screen**. Android: menu → **Add to Home screen**.

## Alerts

Alerts are ordinary phone notifications: tap **Alerts**, tap **Allow**, and tap again to turn them off. They need a small free service to watch for new reports, set up once:

1. Merge or push this code to `main`.
2. Open [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/FewSimple9/whale-tracker/tree/main/cloudflare), sign up for a free Cloudflare account, connect GitHub and choose **Deploy**. There is nothing to fill in or copy. Cloudflare makes its own copy of the `cloudflare` folder in your GitHub account.
3. Put the service's address (it ends in `.workers.dev`) in `ALERTS_URL` at the top of `app.js`. Until then the app has no Alerts button.

On an iPhone, the app must be on the Home Screen (Safari: Share → **Add to Home Screen**).

The service checks every 3 minutes and uses the distance picked under **Within**, from your pin. It stores each subscribed phone's push address, distance and spot (rounded to about half a mile) in your Cloudflare account, never in this repository.

Only you need the Cloudflare account. Anyone else just adds the app to their Home Screen, taps **Alerts** and taps **Allow**, with their own spot and distance. The service takes up to 200 phones, limits how fast one internet address can sign up, and drops phones that turn alerts off, stop accepting them or don't open the app for a year. Changes to the `cloudflare` folder here do not reach your copy until it is deployed again.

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
