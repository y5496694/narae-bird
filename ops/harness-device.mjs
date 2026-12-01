// Local operator CLI. Invoke as the service user over an authenticated admin shell.
import {join} from 'node:path';
import {openStore} from '../store.mjs';
const [command,owner,id,label,port]=process.argv.slice(2);
const data=process.env.DATA_DIR;if(!data)throw Error('DATA_DIR is required');
const store=openStore(join(data,'admin.sqlite'));
try{
 if(command==='register')process.stdout.write(store.enrollHarness(owner,id,label,Number(port))+'\n');
 else if(command==='revoke')process.stdout.write(String(store.db.prepare('DELETE FROM harness_devices WHERE id=? AND owner=?').run(id,owner).changes)+'\n');
 else throw Error('Usage: register OWNER ID LABEL PORT | revoke OWNER ID');
}finally{store.close();}
