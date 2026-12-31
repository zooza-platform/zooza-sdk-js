# Zooza API SDK for JavaScript and TypeScript

The official SDK for the [Zooza API](https://docs.zooza.online/api). It handles access tokens, retries, paging and errors,
and every call is typed.

> **Version 0.x.** Names stay as they are, but types may still get stricter before 1.0.0.

## Install

```bash
npm install @zooza/api
```

It runs on servers: Node.js 22.12 or newer, and Cloudflare Workers. **It refuses to start in a browser**, because a Zooza key
acts as the company's owner.

## Use

You need an [API key](https://docs.zooza.online/api/keys) and the email of an owner of the company.

```ts
import { Zooza } from "@zooza/api";

const zooza = new Zooza({
  region: "eu", // or "uk", "asia": where your company is
  clientId: process.env.ZOOZA_CLIENT_ID!,
  clientSecret: process.env.ZOOZA_CLIENT_SECRET!,
  ownerEmail: process.env.ZOOZA_OWNER_EMAIL!,
});

const programmes = await zooza.programmes.list();
const page = await zooza.classes.list({ page_size: 50 }); // one page: page.total, page.data
const venues = await zooza.venues.listAll(); // every page, in one array
const session = await zooza.sessions.get(123);
```

Create one client and share it, so that all calls use the same access token.

Methods use Zooza's own words (programmes, classes, sessions, venues). Fields are named exactly as the
[API reference](https://docs.zooza.online/api/reference) shows them.

## Errors

Every failed call throws a `ZoozaError`.

```ts
import { ZoozaError } from "@zooza/api";

try {
  await zooza.payments.recordMany(entries);
} catch (error) {
  if (error instanceof ZoozaError && error.mayHaveBeenApplied) {
    // The payment may be recorded. Read the payments first; don't just send it again.
  }
  throw error;
}
```

| Field | Meaning |
|---|---|
| `status` | The HTTP status, or `undefined` when no answer arrived |
| `code` | A stable [error code](https://docs.zooza.online/api/error-codes). Branch on this, not on the message |
| `problems` | On a `422`: everything that was wrong with the request |
| `requestId` | Quote it when you contact support |
| `mayHaveBeenApplied` | A write failed, but the change may have been made |
| `repeat` | On a failed write: what sending it again would do if the first one went through. `no_effect`, `duplicate` (a second record) or `side_effect` (such as another email) |

## What it repeats, and what it doesn't

| Situation | Reads | Writes |
|---|---|---|
| Expired token (`401`) | new token, once more | new token, once more |
| Over the point budget (`429`) | waits, then repeats | waits, then repeats |
| Outage or no answer | repeats, up to 3 times | **never repeats** |

It never waits longer than 60 seconds. A longer wait, such as a used-up daily budget, fails at once. Change this with
`maxRetries`, `maxRetryWait` and `timeout`, in seconds.

`listAll()` returns the whole list or throws. Each page costs points; `zooza.points` shows what was left after the last call.

## Licence

MIT
