# Working on this repository

`@zooza/api`: the Zooza API SDK for JavaScript and TypeScript. To *use* the SDK, read `README.md`.

- `src/generated/` is generated from `openapi/zooza_api_v3.json`. **Never edit either by hand.** `npm run generate` rebuilds the
  code, and `npm run generate -- <file>` takes in a new document first.
- `src/core.ts` holds the behaviour: tokens, retries, paging, errors. `test/behaviour.json` describes it for every Zooza SDK,
  whatever its language. It is a copy, so a change starts at Zooza and not here.
- **Never let a write be repeated after an outage or a timeout.** It could record a payment twice.
- Never log or put in an error message: the client secret, an access token.
- No runtime dependencies. Only what both Node.js and Cloudflare Workers have.
- `version` in `package.json` and `src/version.ts` change together.
- This repository is public.

`node scripts/update.mjs` takes in the live API document and suggests the next version. The workflow "Update from API" runs it
every day and opens a pull request when something changed.

`npm run check` runs the type check, the tests and the build. It needs Node.js 22.18 or newer.
