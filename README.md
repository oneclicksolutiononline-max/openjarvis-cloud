# OpenJarvis Cloud — voice-first MVP

Independent, lightweight cloud companion to the user's existing OpenJarvis Windows installation. This is not a complete port of the upstream Python agents/scheduler/memory/desktop tools. It runs static UI + a Node.js Vercel Function, calls Claude directly, and uses device/browser speech recognition and speech synthesis.

## Vercel setup

Import this private GitHub repository in Vercel. Set these project Environment Variables for Production and Preview, then redeploy:

- `ANTHROPIC_API_KEY`: your Anthropic API key. Sensitive, server-only.
- `JARVIS_PASSWORD`: use a unique randomly generated passphrase of at least 20 characters. Sensitive, server-only.
- `CLAUDE_MODEL`: optional, defaults to the previously working `claude-sonnet-5-5`.

Do not put secrets in GitHub, browser code, chat, or any NEXT_PUBLIC variable. Both the login and paid chat endpoint fail closed if setup is missing. Sessions use a signed HttpOnly cookie and expire after eight hours; changing the passphrase invalidates old sessions. For stronger production protection, enable Vercel Deployment Protection and centrally managed authentication/rate limits before sharing the app with others.

## Use

Open the HTTPS URL on Android Chrome or Windows Chrome/Edge, sign in, choose Marathi/Hindi/English and tap the microphone. The final recognized phrase is submitted automatically. Speak replies uses the device voice. Conversation mode attempts to resume listening after a response, while the page is visible; browser support and voice availability vary. Audio recognition may be provided by the browser vendor. No always-listening wake word or background access.

Chat history is saved in localStorage on the current browser only, not synced across devices. Do not use on shared computers: sign-out blocks API calls but does not wipe stored conversations. Use browser site-data controls to clear it. Claude receives chat context and API usage is billed separately from Claude Pro.

Install from the browser's Add to Home Screen / Install App menu if supported. A network connection is required for chat. No ERP, email, desktop control or background tasks are connected in this version.

## Development

Node.js 24+, no npm dependencies. Run `npm test`. Local server: set the environment variables then `npm run dev`, visit http://localhost:3000. The unit tests mock Claude; actual API and microphone must be verified using the deployed application.
