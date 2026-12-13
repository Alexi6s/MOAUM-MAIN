import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { ensureShape, seed } from '../src/seed.js';
import { createAudit } from '../src/audit.js';
import { ensureSchoolShape, seedSchoolDemo } from '../src/school.js';

const config=buildConfig();
const store=new Store(config.dataDir);
try {
  store.acquireLock();store.load();ensureShape(store);ensureSchoolShape(store);const audit=createAudit(store);
  if(store.isNew)seed(store,config,audit);
  const result=await seedSchoolDemo(store,process.env.DEMO_PASSWORD,audit);
  await store.flush();
  console.log(`MOAUM demo seed complete\nStudents: ${result.students}\nParents: ${result.parents}\nStaff: ${result.staff}\nCredentials: ${result.credentialFile||path.join(config.dataDir,'demo-credentials.csv')}`);
} finally {store.releaseLock();}
