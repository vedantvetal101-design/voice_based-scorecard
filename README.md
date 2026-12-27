# Voice Based Cricket Scoreboard

A voice-enabled, real-time cricket scoreboard with separate Umpire and Audience roles.

## Requirements

- Python 3.10 or newer (standard library only; no pip packages required)
- A modern browser. Chrome or Edge is recommended for microphone speech recognition.

## Run locally

1. Extract this folder.
2. Open a terminal in the extracted folder.
3. Run:

   ```bash
   python server.py
   ```

4. Open **http://localhost:8765** in your browser.
5. Create a match as Umpire, then share the match code and audience password with viewers.

To use another port, set the `PORT` environment variable before starting the server. For example:

```bash
PORT=9000 python server.py
```

On Windows PowerShell:

```powershell
$env:PORT=9000
python server.py
```

## Project files

- `index.html` — application interface
- `styles.css` — responsive theme and layout
- `app.js` — UI, voice input, server communication and live updates
- `engine.js` — cricket event parsing, scoring rules, state and undo logic
- `data.js` — project/review content exposed as `window.PROJECT_DATA`
- `server.py` — Python HTTP API, sessions and server-sent events
- `match_state.json` — persisted match data

## Notes

- The Python server is required. Opening `index.html` directly with `file://` will not provide match APIs or live synchronization.
- Microphone access generally requires `localhost` or HTTPS. Grant microphone permission when prompted.
- Only the Umpire session can change the score. Audience sessions are read-only.
- Back up `match_state.json` before replacing or resetting match data. Treat this file as private because it contains match and account-session metadata.

## Deploy publicly with Render

This repository includes `render.yaml` for a Render Blueprint deployment.

1. Create a GitHub repository and upload the project files.
2. Keep `match_state.json` out of GitHub. It is excluded by `.gitignore` because it can contain private match data and password hashes.
3. In Render, choose **New → Blueprint**, connect the GitHub repository, and deploy the `render.yaml` Blueprint.
4. Render will create the web service and a persistent disk for match state. The persistent disk uses a paid Render instance.
5. Open the `onrender.com` URL shown by Render and test microphone access over HTTPS.

The app uses Python's standard library; no `requirements.txt` is needed. The Render disk keeps match state across normal restarts and deployments. Do not publish `match_state.json`, session cookies, or passwords in a public repository.
