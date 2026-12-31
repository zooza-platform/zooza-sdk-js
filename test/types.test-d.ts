/** Checked by `npm run typecheck`: nothing here runs. */
import type { Class, Zooza } from "../src/index.js";

export async function types(zooza: Zooza) {
  const page = await zooza.classes.list({ page_size: 10 });
  const total: number = page.total;
  const one: Class | undefined = page.data[0];
  const all: Class[] = await zooza.classes.listAll();
  // @ts-expect-error listAll reads every page, so it takes no page
  await zooza.classes.listAll({ page: 1 });
  // @ts-expect-error an unknown filter
  await zooza.classes.list({ nonsense: 1 });
  // @ts-expect-error a register belongs to one session
  await zooza.attendance.getRegister();
  // The filter that is always the same is filled in by the SDK.
  await zooza.sessions.list();
  // Values added to a response later are accepted.
  const registration = await zooza.registrations.get(1);
  if (registration.status === "a_new_status") return;
  return { total, one, all };
}
