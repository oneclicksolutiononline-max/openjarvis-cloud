# OpenJarvis Cloud — voice-first MVP

Independent, lightweight cloud companion to the user's existing OpenJarvis Windows installation. This is not a complete port of the upstream Python agents/scheduler/memory/desktop tools. It runs static UI + a Node.js Vercel Function, calls Claude directly, and uses device/browser speech recognition and speech synthesis.

## Vercel setup

Import this private GitHub repository in Vercel. **First**, set Settings → Deployment Protection → Vercel Authentication → All Deployments. Do not create public exceptions or disable protection. This is the only authentication layer, and every request must be protected. Set these project Environment Variables for Production and Preview, then redeploy:

- `ANTHROPIC_API_KEY`: your Anthropic API key. Sensitive, server-only.
- `JARVIS_AUTH_MODE`: `vercel`. Only enable this when all deployment URLs (including production) are protected.
- `CLAUDE_MODEL`: optional, defaults to the previously working `claude-sonnet-5-5`.

Do not put secrets in GitHub or browser code. The backend refuses to operate unless running on Vercel with the explicit authentication mode. No separate JARVIS password is needed; Vercel controls access. Never share bypass links or disable the protection.

## Use

Open the HTTPS URL on Android Chrome or Windows Chrome/Edge, sign in to Vercel if prompted, choose Marathi/Hindi/English and tap the microphone. The final recognized phrase is submitted automatically. Speak replies uses a matching device voice. Select and test a voice; if Marathi is unavailable, an explicitly labeled Hindi fallback may be selected. No English voice is silently substituted for Marathi. The selected speech language also sets the default response language sent to Claude. Conversation mode attempts to resume listening after a response, while the page is visible; browser support and voice availability vary. Audio recognition may be provided by the browser vendor. No always-listening wake word or background access.

Chat history is saved in localStorage on the current browser only, not synced across devices. Do not use on shared computers: Vercel sign-out does not wipe stored conversations. Use browser site-data controls to clear it. Claude receives chat context and API usage is billed separately from Claude Pro.

Install from the browser's Add to Home Screen / Install App menu if supported. A network connection is required for chat. Optional Web search is per-turn, disabled by default, and may incur additional Anthropic charges; it uses at most three search calls and returns clickable source links if the workspace supports it. No ERP, email, desktop control or background tasks are connected in this version.

## Development

Node.js 24+, no npm dependencies. Run `npm test`. For local frontend development use the loopback-only dev server and mock API; the deployed API requires Vercel authentication. The unit tests mock Claude; actual API and microphone must be verified using the deployed application.
