import pg from "pg";
import { migrate } from "./migrate";
import { seedDemo } from "./demo";

const url = process.env.DATABASE_ADMIN_URL!;
await migrate(url);
const c = new pg.Client({ connectionString: url });
await c.connect();
await seedDemo(c);
await c.end();
console.log("demo data seeded");
