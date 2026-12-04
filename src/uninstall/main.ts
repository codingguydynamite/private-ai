import { dirname } from "node:path";
import { cleanUninstalledExtension } from "./cleanup";

function reportFailure() {
  console.error("Private AI could not remove some local data or settings.");
  process.exitCode = 1;
}

void cleanUninstalledExtension(dirname(__dirname)).then((complete) => {
  if (!complete) reportFailure();
}, reportFailure);
