# JARVIS v2 (development branch `jarvis-v2`)

Voice-first personal AI operating assistant. Claude is the brain, Vercel hosts the app, a small
agent on the Windows laptop carries out approved actions.

**Status: in development. Not deployed. `main` and the live site are unchanged.**

## What is in this branch

| Area | State |
|---|---|
| Central brain (`lib/brain.js`): streaming, automatic tool choice, web search always on, deep research, economy mode | Built, covered by tests with a simulated Claude. Needs a run against the real API. |
| Memory with view/edit/delete, synced history, activity log, Emergency Stop, configurable spend limits | Built and tested against real Postgres (in-process). |
| Device pairing (no passwords) and Windows agent protocol | Built and tested end to end over HTTP. |
| Windows actions (`agent/windows`) | Written; the PowerShell routines have **not** yet run on a real Windows machine. |
| New interface: orb, waveform, light/dark/system themes, responsive, foldable-aware | Built; checked in headless Chrome at phone, tablet and desktop sizes. |
| Voice: pause tolerance, barge-in, sentence streaming, wake word standby, premium and free providers | Built; logic unit-tested. Needs testing with a real microphone and the ElevenLabs key. |
| Screen understanding: browser screen share, photo fallback on phones, laptop screenshot via agent | Built; needs testing on real devices. |
| Realtime push to the laptop (Postgres LISTEN/NOTIFY over one outbound stream), saved web-search switch, Cloudflare and Supabase read tools | Built and tested in-process. The push path has not yet run against Neon. |
| Gmail and Google Calendar (OAuth, encrypted token), reminders, WhatsApp drafts via the laptop, LION ERP read, a switch per integration | Built; tested against simulated Google. Needs the owner's OAuth client and a real run. |
| Biometric app lock (WebAuthn, signature verified on the server) | Built; tested with a virtual authenticator in Chrome. Not yet tried on a real phone. |
| Background push notifications when the app is closed, WhatsApp sending by API | **Not built.** |

## Run locally

    npm install
    npm test                                     # 40 tests
    JARVIS_MOCK=1 JARVIS_AUTH_MODE=dev npm run dev   # interface with a scripted fake Claude

The previous interface is kept at `/classic.html` and the previous endpoint `/api/jarvis` is untouched.

## Deploy checklist (owner approval required for each)

1. Dedicated Postgres database for JARVIS; set `DATABASE_URL`. Never point this at an ERP database.
2. Set the variables in `.env.example` in Vercel.
3. Keep Vercel Authentication on "All Deployments". The laptop agent then needs the project's
   Protection Bypass for Automation secret (`install.ps1 -Bypass ...`). Anyone holding that secret
   passes the outer gate, so it must stay only on the laptop.
4. Test on a Preview deployment on real devices before promoting to Production.

## Safety model

* Risk tiers in `lib/tools.js`: `safe` runs, `notify` runs and is logged, `confirm` waits for approval.
* The agent has a fixed action list (`agent/windows/actions.mjs`); there is no command execution.
  Destructive actions additionally ask on the laptop itself.
* Screen frames and screenshots are sent to Claude for the current question only and are not stored.
* Secrets (cards, OTPs, passwords) are refused by the memory tool.
