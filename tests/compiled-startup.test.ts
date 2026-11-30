import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { existsSync, mkdtempSync, mkdirSync, copyFileSync, readdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

test("compiled server starts with a clean migrated database",{skip:!existsSync("demo/server.mjs")},async()=>{
  const scratch=mkdtempSync(join(tmpdir(),"supportdesk-compiled-"));
  let child:ReturnType<typeof spawn>|undefined;
  try {
    for(const folder of ["demo","drizzle","public"])mkdirSync(join(scratch,folder));
    for(const name of ["app.js","app.css","server.mjs","index.html"])copyFileSync(join("demo",name),join(scratch,"demo",name));
    for(const name of readdirSync("drizzle").filter(name=>name.endsWith(".sql")))copyFileSync(join("drizzle",name),join(scratch,"drizzle",name));
    copyFileSync("public/favicon.svg",join(scratch,"public","favicon.svg"));
    child=spawn(process.execPath,["demo/server.mjs"],{cwd:scratch,env:{...process.env,PORT:"5197",AI_PROVIDER:"none"},windowsHide:true,stdio:["ignore","pipe","pipe"]});
    const exited=once(child,"exit");
    let output="";
    await new Promise<void>((resolveReady,reject)=>{
      const timer=setTimeout(()=>reject(new Error(`Server did not start: ${output}`)),10000);
      child!.once("error",error=>{clearTimeout(timer);reject(error)});
      child!.once("exit",code=>{clearTimeout(timer);reject(new Error(`Server exited early (${code}): ${output}`))});
      child!.stdout!.on("data",data=>{output+=data.toString();if(output.includes("SupportDesk v1: http://127.0.0.1:5197")){clearTimeout(timer);resolveReady();}});
      child!.stderr!.on("data",data=>{output+=data.toString()});
    });
    child.kill("SIGTERM");await exited;
    const db=new DatabaseSync(join(scratch,".supportdesk-data","supportdesk.sqlite"));
    try {assert.equal(db.prepare("PRAGMA user_version").get()!.user_version,3);assert.equal(db.prepare("SELECT COUNT(*) AS n FROM auth_users").get()!.n,0);} finally {db.close();}
  } finally {
    if(child&&child.exitCode===null&&child.signalCode===null){const exited=once(child,"exit");child.kill("SIGTERM");await exited;}
    const absolute=resolve(scratch),allowed=resolve(tmpdir())+sep;
    if(!absolute.startsWith(allowed)||!absolute.slice(allowed.length).startsWith("supportdesk-compiled-"))throw new Error("Refusing to clean an unexpected test directory.");
    rmSync(absolute,{recursive:true,force:true});
  }
});
