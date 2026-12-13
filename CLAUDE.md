# Guess the Agent 5v5

Online party game: 2 teams (Attack and Defense) of up to 5 players each guess the Valorant agent from a clue.
Players join from their phones with a 4-letter room code. Non-commercial fan project.

## Tech
- Node.js + Express + Socket.IO (server.js). Plain HTML, CSS and JavaScript in /public. No front-end framework.
- No database: rooms live in server memory. A room is deleted 30 minutes after everyone leaves.
- Agent data: data/agents.json (made from Valorant_Agents.xlsx). Pictures: assets/agents/<id>.png and
  assets/abilities/<id>-<0..3>.png (3 = ultimate). `npm run fetch-images` downloads HD ones.
- `npm start` runs the server on the PORT environment variable, or 3000.
- `FAST_TEST=1 npm start` + `npm run bots` = 10 fake players play every mode (must print "All tests passed").

## Rules
- The server decides everything: it picks the agent, checks guesses and keeps the score.
  Never send the answer to the phones before the round ends. Clue pictures only go out through random /clue/<token> URLs.
- Mobile first: everything must work on a phone screen in portrait (375 px wide).
- Style: Valorant look. Red #FF4655, dark #0F1923, off-white #ECE8E1, Oswald uppercase titles.
- Keep the code simple and commented so a beginner can follow it.
- After each change, run the bot test and tell me exactly how to test it by hand.
