# Kiosk app library

A shared library of web apps for a touchscreen kiosk. People add and remove links from their own devices, and the kiosk shows them as tiles.

## Run it

Needs Node 18 or later. There are no packages to install.

```
node server.js
```

- Library, for adding and removing apps: `http://localhost:3000/`
- Kiosk view, read-only with larger tiles: `http://localhost:3000/?kiosk=1`

Set the kiosk's browser start page to the `?kiosk=1` address.

## Settings

Set these as environment variables on the host.

| Variable | What it does |
| --- | --- |
| `PORT` | Port to listen on. Default 3000. Most cloud hosts set this for you. |
| `DATA_DIR` | Folder that holds `apps.json`. Default `./data`. |
| `ADMIN_PIN` | Lets anyone who knows it remove any app, through "Manage all apps". Without it, an app can only be removed from the browser that added it. |
| `SUBMIT_CODE` | If set, people must enter this code to submit an app. Use it when the address is public. |

## Hosting

The app list is one JSON file, so the host must keep `DATA_DIR` on storage that survives restarts and deploys:

- **Azure App Service (Linux, Node)**: deploy the folder and set `DATA_DIR=/home/data`.
- **Render, Railway, Fly.io**: attach a persistent disk or volume and point `DATA_DIR` at it.
- **Any container host**: use the `Dockerfile` and mount a volume at `/data`.

Serverless hosts with no disk (Vercel, Netlify, Cloudflare Workers) will not keep the list.

Serve it over HTTPS, and run a single instance.

## How apps open on the kiosk

- **Inside the library**: the app fills the screen with an "App library" button in the corner to go back.
- **Full page**: the kiosk leaves the library and loads the app. Go back with the Android back button or gesture. This is used for sites that refuse to be shown inside another page, and for links the server cannot reach to check, such as apps on a private network.

"Automatically" checks the site when it is submitted and picks one of the two.

## Who can remove an app

Each browser gets a random key, kept in its local storage. An app can be removed from the browser that added it, or by anyone using the admin PIN. Clearing browser data loses that key, so set `ADMIN_PIN`.
