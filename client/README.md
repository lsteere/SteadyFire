# Rapidfyer - UI — React UI

React + Vite conversion of the original PWA.
Communicates with the automation server via WebSocket (WSS).

## Stack

| Tool          | Purpose                                      |
|---------------|----------------------------------------------|
| React 18      | Component model and state management         |
| Vite          | Dev server and production build tool         |
| jsQR          | QR code decode fallback for older browsers   |


## Setup

```bash
# 1. Install dependencies (run once)
npm install

# 2. Start the dev server (hot-reload)
npm run dev
```

Vite will print a local URL (e.g. http://localhost:5173) and a network URL
you can open on any phone or tablet on the same Wi-Fi network.

## Configuration

Edit `src/config.js` to change the WebSocket port:

```js
const CONFIG = {
    wsPort: 8443,   // must match your server
};
```

## Production build

```bash
npm run build
```

Output goes to `dist/`. Serve those static files from your Node.js server
(e.g. `express.static('dist')`). No separate hosting needed.

## Serving from your existing Node.js server

Add this to your server.js after your API/WS setup:

```js
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Serve the built React app for all non-API routes
app.use(express.static(path.join(__dirname, 'ha-ui/dist')));
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'ha-ui/dist/index.html'));
});
```

Run `npm run build` after any UI changes, then restart the server.
