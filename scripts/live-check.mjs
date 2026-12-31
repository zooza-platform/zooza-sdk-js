/**
 * Reads programmes, classes and venues of a real company. Prints only counts, never records.
 *
 *   npm run test:live     with ZOOZA_REGION, ZOOZA_CLIENT_ID, ZOOZA_CLIENT_SECRET and ZOOZA_OWNER_EMAIL in .env
 */
import { Zooza } from "../dist/index.js";

const { ZOOZA_REGION: region, ZOOZA_CLIENT_ID: clientId, ZOOZA_CLIENT_SECRET: clientSecret, ZOOZA_OWNER_EMAIL: ownerEmail } = process.env;
const zooza = new Zooza({ region, clientId, clientSecret, ownerEmail });

const key = await zooza.key.get();
console.log(`key: region ${key.region}, groups ${key.groups?.join(", ")}`);
console.log(`programmes: ${(await zooza.programmes.list()).length}`);

const page = await zooza.classes.list({ page_size: 2 });
const all = await zooza.classes.listAll({ page_size: Math.max(1, Math.ceil(page.total / 3)) });
const ids = new Set(all.map((c) => c.id));
if (all.length !== page.total || ids.size !== all.length) throw new Error(`classes: read ${all.length}, ${ids.size} different, of ${page.total}`);
console.log(`classes: ${all.length}, read page by page, none missing or twice`);
if (all[0]?.id !== undefined && (await zooza.classes.get(all[0].id)).id !== all[0].id) throw new Error("classes.get returned another class");
console.log(`venues: ${(await zooza.venues.listAll()).length}`);

const missing = await zooza.registrations.get(999999999).catch((error) => error);
console.log(`a registration that doesn't exist: ${missing.status} ${missing.code}, request id ${missing.requestId ? "present" : "MISSING"}`);
console.log(`points left: ${zooza.points?.minute.remaining} this minute, ${zooza.points?.day.remaining} today`);
