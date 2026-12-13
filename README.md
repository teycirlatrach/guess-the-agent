# Guess the Agent 5v5

An online party game for 10 friends: 2 teams of 5 join from their phones with a room code and race to name the Valorant agent from a clue.

**Modes:** Blur · Zoom · Ability · Hints · Mix (random mode each round)
**Points:** a right answer gives 100 down to 10 points (the faster, the more), added to your team.

## 1. Run it on your PC

You need [Node.js](https://nodejs.org/en/download) (the LTS version).

1. Unzip this folder (for example on your Desktop).
2. Open PowerShell in the folder: in File Explorer, open the folder, click the address bar, type `powershell` and press Enter.
3. Install the game (once):

   ```powershell
   npm install
   ```

4. Download the HD pictures (once, recommended). The game ships with small starter portraits; this replaces them with sharp ones and adds the ability icons:

   ```powershell
   npm run fetch-images
   ```

5. Start the game:

   ```powershell
   npm start
   ```

6. Open <http://localhost:3000>. Friends on the same Wi-Fi open `http://YOUR-PC-IP:3000` (type `ipconfig` to see your **IPv4 Address**). If Windows asks about the firewall, allow Node.js on private networks.

## 2. Put it online (free, on Render)

1. Create an empty repository on [GitHub](https://github.com) called `guess-the-agent`.
2. In the folder, run (replace YOUR-NAME):

   ```powershell
   git init
   git add .
   git commit -m "Guess the Agent"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/guess-the-agent.git
   git push -u origin main
   ```

3. On [Render](https://render.com): **New > Web Service**, pick the repository, Build command `npm install`, Start command `npm start`, instance **Free**, then **Deploy**.
4. Share the `https://….onrender.com` link. The free server sleeps after 15 minutes without players and takes about a minute to wake up, so open it a minute before you play.

## 3. Test with 10 fake players

```powershell
$env:FAST_TEST=1; npm start
```

Then in a second PowerShell window:

```powershell
npm run bots
```

It plays a short match in every mode with 10 bots and prints `All tests passed`. Close the first window afterwards (test mode uses 6-second rounds).

## Files

| File | What it does |
| --- | --- |
| `server.js` | Rooms, teams, rounds, scoring, clue pictures (the server is the only one who knows the answer) |
| `public/` | The website the phones open: `index.html`, `style.css`, `app.js` |
| `public/bg3d.js` | The 3D animated background (Three.js) |
| `public/img/logo.png` | The gold logo used in the intro and on the home screen |
| `data/agents.json` | The 30 agents: name, role, origin, abilities, ultimate |
| `assets/agents/` | Portraits, `assets/abilities/` ability icons (after `npm run fetch-images`) |
| `scripts/fetch-images.js` | Downloads HD pictures from valorant-api.com |
| `scripts/bots.js` | The 10-bot test |
| `CLAUDE.md` | Project rules for Claude Code, if you keep improving the game with it |

**Add a new agent:** add it to `data/agents.json` (same format, `id` = name in lowercase letters and digits), then run `npm run fetch-images`.

Fan project, free and non-commercial. Valorant, its agents and art belong to Riot Games.
