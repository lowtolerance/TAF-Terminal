# TAF-Terminal

A standalone SSH and Telnet client with a BBS directory. Runs under the vendored MIT-licensed TAF runtime on Node 24 or 26. Uses ssh2 and an isolated xterm headless grid per board. The outer terminal receives TAF cells, never raw remote output.

~~~sh
git clone https://github.com/lowtolerance/TAF-Terminal.git
cd TAF-Terminal
npm ci
npm start
~~~

Use a real interactive terminal, at least 40 columns by 10 rows. Press A to add a board. The directory starts empty. Enter the host without a scheme. For SSH enter the server's SHA256 host key fingerprint obtained from the operator through a trusted channel. Password authentication only. Unverified keys are rejected. Telnet is plaintext, including anything entered at a BBS login prompt. A confirmation is required for each new Telnet connection.

The standalone directory is stored in ~/.taf-terminal/boards.json or in TAF_TERMINAL_HOME. Only the fields below are saved. Login credentials are prompted each time and never stored in the directory.

~~~json
[
  {"name":"Development BBS","protocol":"telnet","host":"127.0.0.1","port":2323,"encoding":"cp437"}
]
~~~

| Directory | Action |
| --- | --- |
| Arrows, Home/End, PgUp/PgDn, wheel | Select |
| Enter or click selected row | Connect or resume |
| 1–4 | Resume a session by slot number |
| / and Esc | Find by board name, host or protocol and clear |
| A, X | Add or remove |
| D | Hang up selected session |
| Q | Close all and exit |

| Inside a session | Action |
| --- | --- |
| F9 | Park the session and return to the directory |
| F10 | Disconnect |
| F11 | Toggle fullscreen (hides local status) |
| F12 or wheel | Scroll back up to 1000 lines |
| Esc or End in history | Return to live output |
| F1–F8, arrows, typing | Send to remote |
| Mouse | Select directory and footer controls, forward SGR clicks when requested |

Press F9 to park a board. The directory shows its slot under `#` and adds
`*` when output arrives in the background. Slot numbers stay put when you
search or hang up another board. Press the digit in the directory to return
to that board. A disconnected slot shows the last screen. Only Enter or
clicking the selected row starts a fresh connection. Inside a live session,
digits still go to the board.

F12 keeps your place in that board’s scrollback as new output arrives,
including while parked. Use arrows or PgUp/PgDn to move, then End or Esc
to return to live input. If the board fills the history buffer, reading
continues from the oldest remaining row.

Up to four live sessions. UTF-8 and CP437, basic Telnet option negotiation including TTYPE and NAWS, SSH PTY resize and color rendering. No key agent, file transfers, clipboard integration or remote graphics protocols. F9–F12 are reserved. Some terminals intercept function keys. Local Ctrl+C is sent to the remote session.

Run npm test for the loopback SSH and Telnet rehearsals. They create temporary test identities in memory and contact no public servers.


## TAF 1.6 client support

Use `npm start -- --detect` at an interactive terminal to negotiate capabilities once.
Startup stays passive by default. Choose `--ansi` instead for keyboard-only CP437
or add `--keyboard-only` to disable pointer input. Add `--client-report` for a
redacted JSON report on stderr after exit. Use a literal `--` before filenames
matching options. Audio, file access and network permissions remain independent.
The vendored runtime source is pinned in `vendor/TAF-REVISION`. Embedded hosts
own their connection and should supply the scoped TAF app view directly.

With `--detect`, a client that supports RBI, such as Relay's experimental build, draws the app from
instructions. Add `--no-rbi` to stay in text, for example to copy from a Relay build without `VIEW1`.
Every other terminal gets the same output as before.

Pass `--bytes-per-second=2400` for adaptive drawing based on an estimated
link speed. File transfers keep their own limits. Use `--reduced-motion`
to set the caller's motion preference. Both work with passive `--ansi`
and with opt-in `--detect`.
