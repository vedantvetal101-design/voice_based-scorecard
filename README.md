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

## Deploy publicly for free with Render

This project includes `render.yaml` for a Render Blueprint deployment using the free web-service plan.

1. Create a GitHub account (if needed) and create a **public or private** repository for this project.
2. Upload the project files to the repository. Include `render.yaml` and `.gitignore`.
3. Do **not** upload `match_state.json`; it is excluded by `.gitignore` because it can contain private match data and password hashes.
4. Sign in to Render, choose **New → Blueprint**, connect the GitHub repository, and deploy.
5. Open the `onrender.com` URL shown by Render. Test creating a match and joining it from another browser/device.

### Important free-tier limitation

The free Render service does not include a persistent disk. Match data is stored in the service's local filesystem and can be lost when the service restarts, is redeployed, or is otherwise recycled. Treat this free deployment as a college-project demo, not as reliable storage for important live matches. Download or otherwise back up match data before replacing the deployment if you need to preserve it. A persistent disk requires a paid Render plan.

The service uses Python's standard library, so no `requirements.txt` is needed. HTTPS is provided by Render, which is suitable for browser microphone permissions. Microphone speech recognition support still depends on the browser; Chrome or Edge is recommended.
