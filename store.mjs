import {DatabaseSync} from 'node:sqlite';
import {randomBytes, scrypt as scryptCb, timingSafeEqual, createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
const scrypt=promisify(scryptCb);
export const digest=s=>createHash('sha256').update(s).digest('hex');
export async function passwordHash(password){const salt=randomBytes(16).toString('hex');return salt+':'+(await scrypt(password,salt,32)).toString('hex');}
export async function passwordMatches(password,encoded){const [salt,hash]=String(encoded).split(':');if(!salt||!hash)return false;const b=await scrypt(String(password),salt,32);const a=Buffer.from(hash,'hex');return a.length===b.length&&timingSafeEqual(a,b);}
export function openStore(file){
 mkdirSync(dirname(file),{recursive:true,mode:0o700});const db=new DatabaseSync(file);
 db.exec(`PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS admins(id TEXT PRIMARY KEY, password_hash TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES admins(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS sites(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES admins(id),slug TEXT UNIQUE NOT NULL,title TEXT NOT NULL,content TEXT NOT NULL,kind TEXT NOT NULL,device TEXT NOT NULL DEFAULT '',published INTEGER NOT NULL DEFAULT 1,revision INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(admin_id);
 CREATE TABLE IF NOT EXISTS harness_devices(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES admins(id),label TEXT NOT NULL,port INTEGER NOT NULL,hash TEXT UNIQUE NOT NULL,created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS harness_controls(id TEXT PRIMARY KEY REFERENCES harness_devices(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS harness_clients(hash TEXT PRIMARY KEY,source TEXT NOT NULL UNIQUE REFERENCES harness_devices(id) ON DELETE CASCADE,expires INTEGER NOT NULL);`);
 if(!db.prepare('PRAGMA table_info(sites)').all().some(c=>c.name==='browser_permissions'))db.exec("ALTER TABLE sites ADD COLUMN browser_permissions TEXT NOT NULL DEFAULT '[]'");
 // Before this migration every row was an administrator. Never infer a role from an email or a profile.
 db.exec('BEGIN IMMEDIATE');
 try{
  if(!db.prepare('PRAGMA table_info(admins)').all().some(c=>c.name==='role')){
   db.exec(`ALTER TABLE admins ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('admin','member'));
            UPDATE admins SET role='admin';`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS narae_members(
    id TEXT PRIMARY KEY REFERENCES admins(id), name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE IF NOT EXISTS narae_requests(
    request TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS narae_actions(
    actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, created_at INTEGER NOT NULL);
   COMMIT;`);
 }catch(e){db.exec('ROLLBACK');throw e;}
 const publicDb=new DatabaseSync(file,{readOnly:true});
 return {
  db,
  async addAdmin(id,password){if(!/^[a-zA-Z0-9@._-]{3,100}$/.test(id))throw Error('Invalid admin ID');if(String(password).length<6)throw Error('Password must have at least 6 characters');this.addAdminHash(id,await passwordHash(password));},
  addAdminHash(id,hash){db.prepare("INSERT INTO admins(id,password_hash,created_at,role) VALUES(?,?,?,'admin')").run(id,hash,Date.now());},
  async verify(id,password){const u=db.prepare('SELECT * FROM admins WHERE id=? AND enabled=1').get(id);if(!u){await scrypt(String(password),'missing-account-padding',32);return false;}return passwordMatches(password,u.password_hash);},
  session(id){const token=randomBytes(32).toString('base64url'),csrf=randomBytes(24).toString('base64url');db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(digest(token),id,csrf,Date.now()+30*86400_000);return {token,csrf,id};},
  authenticate(token){if(!token)return null;return db.prepare('SELECT s.*,a.id,a.role FROM sessions s JOIN admins a ON a.id=s.admin_id WHERE s.hash=? AND s.expires>? AND a.enabled=1').get(digest(token),Date.now());},
  liveSession(hash,owner){return !!db.prepare('SELECT 1 FROM sessions s JOIN admins a ON a.id=s.admin_id WHERE s.hash=? AND s.admin_id=? AND s.expires>? AND a.enabled=1').get(hash,owner,Date.now());},
  revoke(token){db.prepare('DELETE FROM sessions WHERE hash=?').run(digest(token));},
  enrollHarness(owner,id,label,port){
   if(!/^hn-[a-z0-9-]{3,56}$/.test(id)||typeof label!=='string'||!label||label.length>60||!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid device enrollment');
   if(!db.prepare('SELECT 1 FROM admins WHERE id=? AND enabled=1').get(owner))throw Error('Enabled owner account required');
   const token=randomBytes(32).toString('base64url');
   db.prepare('INSERT INTO harness_devices(id,owner,label,port,hash,created_at) VALUES(?,?,?,?,?,?)').run(id,owner,label,port,digest(token),Date.now());return token;
  },
  controlAllowed(id){return !!db.prepare('SELECT 1 FROM harness_controls WHERE id=?').get(id);},
  harness(id){return db.prepare('SELECT id,owner,label,port FROM harness_devices WHERE id=?').get(id);},
  harnessActor(token){if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;const device=db.prepare('SELECT d.id,d.owner,d.label,d.port FROM harness_devices d JOIN admins a ON a.id=d.owner AND a.enabled=1 WHERE d.hash=?').get(digest(token));return device?{id:device.owner,device,rawToken:token}:null;},
  sites(owner){return db.prepare('SELECT * FROM sites WHERE owner=? ORDER BY created_at DESC').all(owner);},
  published(){return db.prepare('SELECT slug,title,content,kind FROM sites WHERE published=1 AND owner IN (SELECT id FROM admins WHERE enabled=1) ORDER BY created_at').all();},
  site(id,owner){return db.prepare('SELECT * FROM sites WHERE id=? AND owner=?').get(id,owner);},
  bySlug(slug){return publicDb.prepare(`SELECT s.* FROM sites s JOIN admins a ON s.owner=a.id WHERE s.slug=? AND s.published=1 AND a.enabled=1
   AND ((a.role='admin' AND instr(s.slug,'/')=0) OR (a.role='member' AND substr(s.slug,1,length(a.id)+1)=a.id||'/'))`).get(slug);},
  issueHarnessClient(owner,id){
   if(!db.prepare('SELECT 1 FROM harness_devices d JOIN admins a ON a.id=d.owner AND a.enabled=1 WHERE d.id=? AND d.owner=?').get(id,owner))throw Error('Enabled device owner required');
   const token=randomBytes(32).toString('base64url'),now=Date.now();
   db.prepare('DELETE FROM harness_clients WHERE source=? AND expires<=?').run(id,now);
   db.prepare('INSERT INTO harness_clients(hash,source,expires) VALUES (?,?,?)').run(digest(token),id,now+90*86400_000);
   return token;
  },
  harnessClient(token){
   if(!/^[A-Za-z0-9_-]{43}$/.test(token||''))return null;
   return db.prepare('SELECT c.hash,c.source,d.owner AS id FROM harness_clients c JOIN harness_devices d ON d.id=c.source JOIN admins a ON a.id=d.owner AND a.enabled=1 WHERE c.hash=? AND c.expires>?').get(digest(token),Date.now())||null;
  },
  close(){publicDb.close();db.close();}
 };
}
