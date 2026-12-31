import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'

test('community rooms enforce accounts, generated IDs, passwords, superadmin, capacity, TTL and host tokens', () => {
  const root = mkdtempSync(join(tmpdir(), 'nclr-rooms-'))
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATA_DIR: root,
    PUBLIC_ORIGIN: 'http://localhost:8080',
  }
  const input = `
    import assert from 'node:assert/strict';
    const {default:app}=await import(${JSON.stringify(resolve('server/app.ts'))});
    const {id,one,run}=await import(${JSON.stringify(resolve('server/database/index.ts'))});
    const {hashPassword}=await import(${JSON.stringify(resolve('server/auth/password.ts'))});
    const base='http://localhost:8080';
    const passwords={};
    async function seed(name,superadmin=false) {
      const userId=id(), password='correct-horse-'+name;
      passwords[name]=password;
      run('INSERT INTO users(id,username,display_name,password,email_verified) VALUES(?,?,?,?,1)',
        userId,name,name.toUpperCase(),await hashPassword(password));
      if (superadmin) run("INSERT INTO roles(user_id,role) VALUES(?,'superadmin')",userId);
      return userId;
    }
    async function login(name) {
      const response=await app.request(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({username:name,password:passwords[name],kind:'app',label:'Room API test'})});
      assert.equal(response.status,200);
      return (await response.json()).accessToken;
    }
    async function request(path,token,method='GET',payload,headers={}) {
      const response=await app.request(base+path,{method,headers:{
        ...(token?{Authorization:'Bearer '+token}:{}),
        ...(payload!==undefined?{'Content-Type':'application/json'}:{}),...headers},
        body:payload===undefined?undefined:JSON.stringify(payload)});
      const text=await response.text();
      return {status:response.status,body:text?JSON.parse(text):null};
    }
    const hostA=await seed('room-host-a'),hostB=await seed('room-host-b'),owner=await seed('room-owner',true);
    const members=[];
    for (let i=0;i<10;i++) { await seed('room-member-'+i); members.push(await login('room-member-'+i)); }
    const hostAToken=await login('room-host-a'),hostBToken=await login('room-host-b'),ownerToken=await login('room-owner');
    const session=await request('/api/auth/session',ownerToken);
    assert.deepEqual(session.body.user.roles,['superadmin']);

    assert.equal((await request('/api/v1/launcher/rooms',null)).status,401);
    assert.equal((await request('/api/v1/launcher/rooms',null,'POST',{password:'x'})).status,401);
    const named=await request('/api/v1/launcher/rooms',hostAToken,'POST',{name:'Not allowed'});
    assert.equal(named.status,422);
    const forged=await request('/api/v1/launcher/rooms',hostAToken,'POST',{id:'12345678'});
    assert.equal(forged.status,422);

    const created=await request('/api/v1/launcher/rooms',hostAToken,'POST',{password:'room-secret',gameVersion:'26.3'});
    assert.equal(created.status,201);
    const room=created.body.room,roomToken=created.body.roomToken;
    assert.match(room.id,/^\\d{8}$/);
    assert.equal(room.status,'starting');
    assert.equal(room.passwordProtected,true);
    assert.equal(room.capacity,8);
    assert.equal(room.memberCount,1);
    assert.equal(room.isHost,true);
    assert.equal(typeof roomToken,'string');
    assert.equal(roomToken.length,43);
    assert.equal('name' in room,false);

    const early=await request('/api/v1/launcher/rooms/'+room.id+'/join',members[0],'POST',{password:'room-secret'});
    assert.equal(early.status,409);
    assert.equal(early.body.error.code,'room_not_ready');

    assert.equal((await request('/api/v1/launcher/rooms/'+room.id+'/report',null,'POST',{status:'closed'})).status,401);
    const badToken=await request('/api/v1/launcher/rooms/'+room.id+'/report','unused','POST',{status:'closed'},{'X-NCLR-Room-Token':'A'.repeat(43)});
    assert.equal(badToken.status,403);
    assert.equal(badToken.body.error.code,'invalid_room_token');

    const mods=Array.from({length:1024},(_,i)=>({
      id:('mod_'+String(i).padStart(4,'0')+'_'+'x'.repeat(64)).slice(0,64),
      version:('1.0.'+String(i).padStart(4,'0')+'_'+'y'.repeat(64)).slice(0,64),
      side:i%2===0?'both':'server',
    }));
    const duplicate=[mods[0],{...mods[0],version:'2.0.0'}];
    const dupReport=await request('/api/v1/launcher/rooms/'+room.id+'/report',null,'POST',
      {status:'open',code:'123456',requiredMods:duplicate},{'X-NCLR-Room-Token':roomToken});
    assert.equal(dupReport.status,422);
    const tooMany=[...mods,{id:'overflow',version:'1.0.0',side:'server'}];
    const overReport=await request('/api/v1/launcher/rooms/'+room.id+'/report',null,'POST',
      {status:'open',code:'123456',requiredMods:tooMany},{'X-NCLR-Room-Token':roomToken});
    assert.equal(overReport.status,422);
    const reported=await request('/api/v1/launcher/rooms/'+room.id+'/report',null,'POST',
      {status:'open',code:'123456',requiredMods:mods},{'X-NCLR-Room-Token':roomToken});
    assert.equal(reported.status,200);
    assert.equal(reported.body.status,'open');

    const list=await request('/api/v1/launcher/rooms',members[0]);
    assert.equal(list.status,200);
    assert.equal(list.body.items.length,1);
    assert.equal(list.body.items[0].memberCount,1);
    assert.equal(list.body.items[0].requiredMods.length,1024);
    assert.equal(list.body.items[0].isHost,false);
    const serialized=JSON.stringify(list.body);
    for (const secret of [roomToken,'123456','room-secret','password_hash','token_hash']) assert.equal(serialized.includes(secret),false);

    const missing=await request('/api/v1/launcher/rooms/'+room.id+'/join',members[0],'POST',{});
    assert.equal(missing.status,403);
    assert.equal(missing.body.error.code,'room_password_required');
    const wrong=await request('/api/v1/launcher/rooms/'+room.id+'/join',members[0],'POST',{password:'wrong-pass'});
    assert.equal(wrong.status,403);
    assert.equal(wrong.body.error.code,'invalid_room_password');
    assert.equal((await request('/api/v1/launcher/rooms/'+room.id+'/join',hostAToken,'POST',{password:'room-secret'})).status,409);

    const joined=await request('/api/v1/launcher/rooms/'+room.id+'/join',members[0],'POST',{password:'room-secret'});
    assert.equal(joined.status,200);
    assert.equal(joined.body.code,'123456');
    assert.equal(joined.body.passwordBypassed,false);
    assert.equal(joined.body.requiredMods.length,1024);
    assert.equal(joined.body.room.memberCount,2);
    assert.equal(joined.body.room.joined,true);

    const bypass=await request('/api/v1/launcher/rooms/'+room.id+'/join',ownerToken,'POST',{password:'definitely-wrong'});
    assert.equal(bypass.status,200);
    assert.equal(bypass.body.passwordBypassed,true);
    assert.equal(bypass.body.code,'123456');

    assert.equal((await request('/api/v1/launcher/rooms/'+room.id+'/close',members[0],'POST',{})).status,403);
    const closed=await request('/api/v1/launcher/rooms/'+room.id+'/close',hostAToken,'POST',{});
    assert.equal(closed.status,204);
    const afterClose=await request('/api/v1/launcher/rooms/'+room.id+'/join',members[1],'POST',{password:'room-secret'});
    assert.equal(afterClose.status,410);
    assert.equal(afterClose.body.error.code,'room_closed');
    assert.equal((await request('/api/v1/launcher/rooms',members[1])).body.items.length,0);

    const full=await request('/api/v1/launcher/rooms',hostBToken,'POST',{});
    assert.equal(full.status,201);
    const fullToken=full.body.roomToken,fullId=full.body.room.id;
    assert.equal((await request('/api/v1/launcher/rooms/'+fullId+'/report',null,'POST',
      {status:'open',code:'654321',requiredMods:[]},{'X-NCLR-Room-Token':fullToken})).status,200);
    for (let i=0;i<7;i++) {
      const result=await request('/api/v1/launcher/rooms/'+fullId+'/join',members[i],'POST',{});
      assert.equal(result.status,200,'member '+i);
    }
    const fullByMember=await request('/api/v1/launcher/rooms/'+fullId+'/join',members[7],'POST',{});
    assert.equal(fullByMember.status,409);
    assert.equal(fullByMember.body.error.code,'room_full');
    const fullByOwner=await request('/api/v1/launcher/rooms/'+fullId+'/join',ownerToken,'POST',{});
    assert.equal(fullByOwner.status,409);
    assert.equal(fullByOwner.body.error.code,'room_full');
    assert.equal((await request('/api/v1/launcher/rooms/'+fullId+'/close',ownerToken,'POST',{})).status,204);

    const expiry=await request('/api/v1/launcher/rooms',hostAToken,'POST',{});
    const expiryId=expiry.body.room.id,expiryToken=expiry.body.roomToken;
    assert.equal((await request('/api/v1/launcher/rooms/'+expiryId+'/report',null,'POST',
      {status:'open',code:'111222',requiredMods:[]},{'X-NCLR-Room-Token':expiryToken})).status,200);
    run('UPDATE launcher_rooms SET expires_at=unixepoch()-1 WHERE id=?',expiryId);
    assert.equal((await request('/api/v1/launcher/rooms',hostAToken)).body.items.length,0);
    const expired=await request('/api/v1/launcher/rooms/'+expiryId+'/join',members[8],'POST',{});
    assert.equal(expired.status,410);
    assert.equal((await request('/api/v1/launcher/rooms/'+expiryId+'/report',null,'POST',
      {status:'open',code:'111222',requiredMods:[]},{'X-NCLR-Room-Token':expiryToken})).status,410);

    const failed=await request('/api/v1/launcher/rooms',hostAToken,'POST',{});
    assert.equal((await request('/api/v1/launcher/rooms/'+failed.body.room.id+'/report',null,'POST',
      {status:'failed',code:null,requiredMods:[]},{'X-NCLR-Room-Token':failed.body.roomToken})).status,200);
    const failedJoin=await request('/api/v1/launcher/rooms/'+failed.body.room.id+'/join',members[9],'POST',{});
    assert.equal(failedJoin.status,409);
    assert.equal(failedJoin.body.error.code,'room_failed');

    const openapi=await app.request(base+'/docs/community/openapi.json');
    const spec=await openapi.json();
    assert.deepEqual(spec.paths['/api/v1/launcher/rooms'].get.security,[{AppBearer:[]},{WebCookie:[],CSRF:[]}]);
    assert.deepEqual(spec.paths['/api/v1/launcher/rooms/{id}/report'].post.security,[{RoomToken:[]}]);

    console.log(JSON.stringify({ok:true,roomId:room.id,roomTokenLength:roomToken.length,mods:mods.length}));
  `
  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', input], { env, encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: true, roomTokenLength: 43, mods: 1024 })
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})
