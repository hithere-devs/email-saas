import { database } from "./db";

const handle = database();
await handle.migrate();
await handle.close();
console.log("Database is up to date.");
