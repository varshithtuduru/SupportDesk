import { spawnSync, spawn } from "node:child_process";
const build=spawnSync(process.execPath,["scripts/build-demo.mjs"],{stdio:"inherit",windowsHide:true});
if(build.error||build.status!==0){console.error("The local build failed. Check the message above.");process.exitCode=build.status??1;}
else {
  console.log("Source built. To apply later source edits, stop and run npm run dev again.");
  const server=spawn(process.execPath,["demo/server.mjs"],{stdio:"inherit",windowsHide:true});
  server.on("error",error=>{console.error(error.message);process.exitCode=1;});
  server.on("exit",code=>{process.exitCode=code??0;});
  process.on("SIGINT",()=>server.kill("SIGINT"));
  process.on("SIGTERM",()=>server.kill("SIGTERM"));
}
