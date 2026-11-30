import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
const files=readdirSync("tests").filter(name=>name.endsWith(".test.ts")).sort().map(name=>`tests/${name}`);
const result=spawnSync(process.execPath,["--experimental-strip-types","--test",...files],{stdio:"inherit",windowsHide:true});
if(result.error)console.error(result.error.message);
process.exitCode=result.status??1;
