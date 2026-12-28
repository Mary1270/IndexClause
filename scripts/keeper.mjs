import path from "node:path";
import { ROOT } from "./compile.mjs";
import { connect, keeperFor } from "./connect.mjs";
import { json, loadJson, log, saveJson, sleep } from "./net.mjs";

const FILE = path.join(ROOT, "build", "keeper-state.json");
const ctx = await connect();
const state = loadJson(FILE, {});
const keeper = keeperFor(ctx, state);
const until = Date.now() + Number(process.env.KEEPER_MINUTES || 10) * 60_000;
do {
  for (const r of await keeper.tick()) log(json(r).replace(/\s+/g, " "));
  saveJson(FILE, state);
  if (Date.now() < until) await sleep(60_000);
} while (Date.now() < until);
