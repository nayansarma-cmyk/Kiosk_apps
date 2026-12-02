# Kiosk app library

A shared library of web apps for a touchscreen kiosk. People add and remove links from their own devices, and the kiosk shows them as tiles.

## Run it

Needs Node 18 or later. There are no packages to install.

```
node serve.js
```

- Library, for adding and removing apps: `http://localhost:3000/`
- Kiosk view, read-only with larger tiles: `http://localhost:3000/?kiosk=1`

See "Running on the kiosk" below for setting up the kiosk itself.

## Running on the kiosk

The site installs as a full-screen app on Android signage (portrait touchscreen).

1. Open the site in Chrome on the kiosk.
2. Open the ⋮ menu and choose **Install app** (on some versions, **Add to Home screen** → **Install**).
3. Always launch it from the home-screen icon. Launched that way it opens full screen in kiosk mode, with no address bar.

Fallback: install **Fully Kiosk Browser** and set its start URL to `https://<your-site>/?kiosk`.

Kiosk mode turns on by itself when any of these is true:

- the address has `?kiosk`
- the site was launched as the installed app
- the screen is portrait and at least 480px wide

Add `?demo` to the address to force kiosk mode off, for example to add or edit apps from a portrait tablet.

In kiosk mode the page:

- hides submitting, editing and removing
- shows "Tap or press OK to start" if it is not yet full screen; a tap or any key (such as OK on a remote) goes full screen
- keeps the screen awake
- hides the mouse cursor after 3 seconds, and blocks right-click, pinch-zoom and text selection outside input fields

Apps that open "as a full page" leave the library's address, so the installed app shows a thin bar with the app's address while they are open. Apps that open "inside the library" stay full screen.

## Settings

Set these as environment variables on the host.

| Variable | What it does |
| --- | --- |
| `PORT` | Port to listen on. Default 3000. Most cloud hosts set this for you. |
| `DATA_DIR` | Folder that holds `apps.json`. Default `./data`. |
| `ADMIN_PIN` | Lets anyone who knows it remove any app, through "Manage all apps". Without it, an app can only be removed from the browser that added it. |
| `SUBMIT_CODE` | If set, people must enter this code to submit an app. Use it when the address is public. |

## Hosting

### Vercel

Vercel serves `public/` as static files and `api/` as functions. It has no disk that lasts, so the app list is kept in a database:

1. Connect a database to the Vercel project. Either works:
   - **Supabase**: the integration adds `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Then run `supabase.sql` once in the Supabase SQL editor to create the table.
   - **Upstash for Redis**: the integration adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`). Nothing else to set up.
2. Add `ADMIN_PIN` and, if you want one, `SUBMIT_CODE` under **Settings → Environment Variables**.
3. Redeploy so the functions pick up the new variables.

Until this is done, the page loads but shows a message saying what is missing.

### Hosts with a disk

Without the Redis variables, the app list is one JSON file, so the host must keep `DATA_DIR` on storage that survives restarts and deploys:

- **Azure App Service (Linux, Node)**: deploy the folder and set `DATA_DIR=/home/data`.
- **Render, Railway, Fly.io**: attach a persistent disk or volume and point `DATA_DIR` at it.
- **Any container host**: use the `Dockerfile` and mount a volume at `/data`.

Serve it over HTTPS, and run a single instance.

## How apps open on the kiosk

- **Inside the library**: the app fills the screen with an "App library" button in the corner to go back.
- **Full page**: the kiosk leaves the library and loads the app. Go back with the Android back button or gesture. This is used for sites that refuse to be shown inside another page, and for links the server cannot reach to check, such as apps on a private network.

"Automatically" checks the site when it is submitted and picks one of the two.

## Who can remove an app

Each browser gets a random key, kept in its local storage. An app can be removed from the browser that added it, or by anyone using the admin PIN. Clearing browser data loses that key, so set `ADMIN_PIN`.
