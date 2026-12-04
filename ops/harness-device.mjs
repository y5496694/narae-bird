// Local operator CLI. Invoke as the service user over an authenticated admin shell.
import {join} from 'node:path';
import {openStore} from '../store.mjs';
const [command,owner,id,label,port]=process.argv.slice(2);
const data=process.env.DATA_DIR;if(!data)throw Error('DATA_DIR is required');
const store=openStore(join(data,'admin.sqlite'));
try{
 if(command==='register')process.stdout.write(store.enrollHarness(owner,id,label,Number(port))+'\n');
 else if(command==='revoke')process.stdout.write(String(store.db.prepare('DELETE FROM harness_devices WHERE id=? AND owner=?').run(id,owner).changes)+'\n');
 else if(command==='client-issue')process.stdout.write(store.issueHarnessClient(owner,id)+String.fromCharCode(10));
 else if(command==='client-revoke')process.stdout.write(String(store.db.prepare('DELETE FROM harness_clients WHERE source IN (SELECT id FROM harness_devices WHERE id=? AND owner=?)').run(id,owner).changes)+String.fromCharCode(10));
 else if(command==='control-on'||command==='control-off'){
  if(store.harness(id)?.owner!==owner)throw Error('Device owner mismatch');
  const sql=command==='control-on'?'INSERT OR IGNORE INTO harness_controls(id) VALUES(?)':'DELETE FROM harness_controls WHERE id=?';
  store.db.prepare(sql).run(id);process.stdout.write(String(store.controlAllowed(id))+'\n');
 }
 else throw Error('Usage: register OWNER ID LABEL PORT | revoke OWNER ID | control-on OWNER ID | control-off OWNER ID');
}finally{store.close();}
