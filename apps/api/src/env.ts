import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";

// Resolves to the repo root from both src/ (tsx) and dist/ (node).
const ENV_PATH = fileURLToPath(new URL("../../../.env", import.meta.url));

// Variables already set in the environment take precedence over the file.
if (existsSync(ENV_PATH)) process.loadEnvFile(ENV_PATH);
