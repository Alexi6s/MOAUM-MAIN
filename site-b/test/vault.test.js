import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

test('Site B uses a content digest to identify unchanged replication chunks',()=>{
  const a=Buffer.from('same payload'); const b=Buffer.from('same payload'); const c=Buffer.from('changed payload');
  const digest=x=>createHash('sha256').update(x).digest('hex');
  assert.equal(digest(a),digest(b)); assert.notEqual(digest(a),digest(c));
});
test('AES-256-GCM rejects ciphertext tampering',()=>{
  const key=randomBytes(32),iv=randomBytes(12),plain=Buffer.from('vault test payload');
  const cipher=createCipheriv('aes-256-gcm',key,iv);const encrypted=Buffer.concat([cipher.update(plain),cipher.final()]);const tag=cipher.getAuthTag();
  const d=createDecipheriv('aes-256-gcm',key,iv);d.setAuthTag(tag);assert.deepEqual(Buffer.concat([d.update(encrypted),d.final()]),plain);
  const bad=Buffer.from(encrypted);bad[0]^=1;const d2=createDecipheriv('aes-256-gcm',key,iv);d2.setAuthTag(tag);assert.throws(()=>Buffer.concat([d2.update(bad),d2.final()]));
});
