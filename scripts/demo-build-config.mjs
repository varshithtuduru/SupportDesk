import { createRequire } from "node:module";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
function packageRoot(name) {
  const directory = process.env.SUPPORTDESK_DEPENDENCIES
    ? path.join(path.resolve(process.env.SUPPORTDESK_DEPENDENCIES), name)
    : path.dirname(require.resolve(`${name}/package.json`));
  return realpathSync(directory);
}

// nodePaths is only a fallback. Explicit aliases prevent ancestor node_modules
// or a dependency's own lookup from introducing another copy of React.
export const demoAliases = Object.fromEntries(
  ["react", "react-dom", "lucide-react"].map(name => [name, packageRoot(name)]),
);
const versionOf = name => JSON.parse(readFileSync(path.join(demoAliases[name], "package.json"), "utf8")).version;
export const demoReactVersion = versionOf("react");
if (demoReactVersion !== versionOf("react-dom")) {
  throw new Error(`The demo needs matching React and ReactDOM versions. Found ${demoReactVersion} and ${versionOf("react-dom")}.`);
}

export function assertSingleReactRuntime(metafile) {
  for (const name of ["react", "react-dom"]) {
    const marker = `/node_modules/${name}/`;
    const packageDirectories = new Set(Object.keys(metafile.inputs).flatMap(input => {
      const normalized = path.resolve(input).replaceAll("\\", "/");
      const offset = normalized.lastIndexOf(marker);
      return offset < 0 ? [] : [normalized.slice(0, offset + marker.length - 1).toLowerCase()];
    }));
    if (packageDirectories.size !== 1) {
      throw new Error(`Expected exactly one ${name} package in the demo, found ${packageDirectories.size}.`);
    }
    const expected = demoAliases[name].replaceAll("\\", "/").toLowerCase();
    if (!packageDirectories.has(expected)) {
      throw new Error(`The demo resolved ${name} outside the selected dependency directory.`);
    }
  }
}
