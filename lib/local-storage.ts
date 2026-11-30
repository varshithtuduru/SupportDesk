/** SQLite and filesystem adapters for the portable Node.js application. */
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync } from "node:fs";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";

export class LocalStatement {
  db: LocalDatabase;
  sql: string;
  values: Array<string | number | null> = [];
  constructor(db: LocalDatabase, sql: string) { this.db = db; this.sql = sql; }
  bind(...values: Array<string | number | null>) { const s = new LocalStatement(this.db,this.sql); s.values=values; return s; }
  async first<T>() { return (this.db.sqlite.prepare(this.sql).get(...this.values) ?? null) as T | null; }
  async all<T>() { return {results:this.db.sqlite.prepare(this.sql).all(...this.values) as T[],success:true}; }
  execute() { const result=this.db.sqlite.prepare(this.sql).run(...this.values); return {success:true,results:[],meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}}; }
  async run() { return this.execute(); }
}

export class LocalDatabase {
  sqlite: DatabaseSync;
  constructor(dataDirectory: string, migrationDirectory: string) {
    mkdirSync(dataDirectory,{recursive:true});
    const databasePath=join(dataDirectory,"supportdesk.sqlite");
    this.sqlite=new DatabaseSync(databasePath);
    try {
      this.sqlite.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
      const version=Number(this.sqlite.prepare("PRAGMA user_version").get()!.user_version);
      const migrations=existsSync(migrationDirectory) ? readdirSync(migrationDirectory).filter(name=>/^\d.*\.sql$/.test(name)).sort() : [];
      if (!migrations.length) throw new Error("Database migrations are missing. Extract the entire SupportDesk folder.");
      if (version>migrations.length) throw new Error("This database was created by a newer SupportDesk release.");
      if (version>0 && version<migrations.length) {
        this.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        const backups=join(dataDirectory,"migration-backups"); mkdirSync(backups,{recursive:true});
        copyFileSync(databasePath,join(backups,`before-v${version}-${Date.now()}.sqlite`));
      }
      for (let i=version;i<migrations.length;i++) {
        this.sqlite.exec("BEGIN IMMEDIATE");
        try { this.sqlite.exec(readFileSync(join(migrationDirectory,migrations[i]),"utf8")); this.sqlite.exec(`PRAGMA user_version=${i+1}; COMMIT;`); }
        catch(error) { this.sqlite.exec("ROLLBACK"); throw error; }
      }
    } catch(error) { this.sqlite.close(); throw error; }
  }
  prepare(sql:string) { return new LocalStatement(this,sql); }
  async batch(statements:LocalStatement[]) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try { const results=statements.map(s=>s.execute());this.sqlite.exec("COMMIT");return results; }
    catch(error) { this.sqlite.exec("ROLLBACK");throw error; }
  }
}

export class FileBucket {
  directory:string;
  constructor(directory:string) { this.directory=directory;mkdirSync(directory,{recursive:true}); }
  filePath(key:string) { return join(this.directory,createHash("sha256").update(key).digest("hex")); }
  async put(key:string,bytes:Uint8Array) { await writeFile(this.filePath(key),bytes,{flag:"wx"});return {}; }
  async get(key:string) { try {return {body:new Uint8Array(await readFile(this.filePath(key)))}} catch(error) {if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;} }
  async delete(key:string) { try {await unlink(this.filePath(key))} catch(error) {if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;} }
}
