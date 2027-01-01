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
    const {one,run}=await import(${JSON.stringify(resolve('server/database/index.ts'))});
    const {fixtureSession}=await import(${JSON.stringify(resolve('tests/v2/session-fixture.ts'))});
    const base='http://localhost:8080';
    async function login(name,role) { return (await fixtureSession(name,'app',role)).accessToken; }
    async function request(path,token,method='GET',payload,headers={}) {
      const response=await app.request(base+path,{method,headers:{
        ...(token?{Authorization:'Bearer '+token}:{}),
        ...(payload!==undefined?{'Content-Type':'application/json'}:{}),...headers},
        body:payload===undefined?undefined:JSON.stringify(payload)});
      const text=await response.text();
      return {status:response.status,body:text?JSON.parse(text):null};
    }
    const members=[];
    for (let i=0;i<10;i++) members.push(await login('room-member-'+i));
    const hostAToken=await login('room-host-a'),hostBToken=await login('room-host-b'),ownerToken=await login('room-owner','superadmin');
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
    assert.equal(room.hidden,false);
    assert.equal((await request('/api/v1/launcher/rooms/'+room.id,hostBToken)).body.room.hidden,false);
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

    // A full lobby can assemble, talk, and free seats before the world opens.
    const lobby=await request('/api/v1/launcher/rooms',hostAToken,'POST',{lobby:true,hidden:true,password:'friends',requiredMods:mods.slice(0,2)});
    assert.equal(lobby.status,201);
    const lobbyId=lobby.body.room.id, hostSeat=lobby.body.seat;
    const endpoint='/api/v1/launcher/rooms/'+lobbyId;
    assert.equal(lobby.body.room.hidden,true);
    for(const token of [hostAToken,members[0],ownerToken])
      assert.deepEqual((await request('/api/v1/launcher/rooms',token)).body.items,[]);
    assert.equal((await request(endpoint,null)).status,401);
    for(const invalid of [endpoint.slice(0,-1),endpoint+'1',endpoint.slice(0,-1)+'x'])
      assert.equal((await request(invalid,members[0])).status,404);
    const found=await request(endpoint,members[0]);
    assert.equal(found.status,200);
    assert.equal(found.body.room.id,lobbyId);
    assert.equal(found.body.room.hidden,true);
    assert.equal(found.body.room.joined,false);
    assert.equal(found.body.room.passwordProtected,true);
    assert.equal(found.body.room.memberCount,1);
    for(const key of ['code','tokenHash','roomToken','passwordHash','seat','ticket','messages','members'])
      assert.equal(key in found.body.room || key in found.body,false);
    const hostHeader={'X-NCLR-Room-Token':lobby.body.roomToken};
    const act=(action,token,body,headers)=>request('/api/v1/launcher/rooms/'+lobbyId+'/'+action,token,'POST',body,headers);
    const admit=token=>act('join',token,{lobby:true,password:'friends'});
    assert.equal((await act('join',members[0],{lobby:true})).status,403);
    const alice=await admit(members[0]), a={seat:alice.body.seat}, h={seat:hostSeat};
    assert.equal(alice.body.code,null);
    assert.equal(alice.body.requiredMods.length,2);
    assert.equal((await act('launch',members[0],a)).body.error.code,'room_not_ready');
    // Even a valid host token, password or seat cannot substitute for a community login.
    for (const [action,payload] of Object.entries({
      join:{lobby:true,password:'friends'},close:{},lobby:a,chat:{...a,text:'hello'},ready:{...a,ready:true},
      kick:{...h,target:a.seat},leave:a,launch:a,
    })) {
      for (const headers of [{},hostHeader]) {
        const anonymous=await act(action,null,payload,headers);
        assert.equal(anonymous.status,401,action);
        assert.equal(anonymous.body.error.code,'login_required',action);
      }
    }
    assert.equal((await act('lobby',members[1],a)).status,403);
    assert.equal((await act('chat',members[1],{...a,text:'no'})).status,403);
    assert.equal((await act('ready',members[0],{...h,ready:true})).status,403);
    assert.equal((await act('ready',members[0],{...a,ready:true})).status,204);
    assert.equal((await act('kick',members[0],{...a,target:hostSeat})).status,403);
    assert.equal((await act('kick',hostAToken,{...h,target:hostSeat})).status,409);
    for(const text of ['  ','a'+String.fromCharCode(1),'x'.repeat(301)])
      assert.equal((await act('chat',members[0],{...a,text})).status,422);
    assert.equal((await act('chat',members[0],{...a,text:'  来了  '})).status,204);
    const state=(await act('lobby',hostAToken,h)).body;
    assert.equal(state.members.length,2);
    assert.equal(state.members[0].role,'host');
    assert.equal(state.members[1].ready,true);
    assert.equal(state.members[1].displayName,'ROOM-MEMBER-0');
    assert.ok('avatar' in state.members[1]);
    assert.equal(state.messages[0].text,'来了');
    assert.equal(state.messages[0].username,'room-member-0');
    const delta=(await act('lobby',members[0],{...a,knownMods:state.modRevision,after:state.messages[0].id})).body;
    assert.deepEqual(delta.messages,[]);
    assert.ok(!('requiredMods' in delta.room));
    assert.equal((await act('ready',members[0],{...a,ready:false})).status,204);
    for(let i=0;i<7;i++) assert.equal((await act('chat',members[0],{...a,text:'ok'})).status,204);
    assert.equal((await act('chat',members[0],{...a,text:'too fast'})).status,429);
    const admin=await act('join',ownerToken,{lobby:true});
    assert.equal(admin.body.passwordBypassed,true);
    const adm={seat:admin.body.seat};
    assert.equal((await act('kick',ownerToken,{...adm,target:a.seat})).status,403);
    for(let i=1;i<=5;i++) assert.equal((await admit(members[i])).status,200);
    assert.equal((await admit(members[6])).body.error.code,'room_full');
    assert.equal((await act('leave',members[0],a)).status,204);
    assert.equal((await act('lobby',members[0],a)).status,403);
    const reentered=await admit(members[0]), a2={seat:reentered.body.seat};
    assert.notEqual(a2.seat,a.seat);
    assert.equal((await act('leave',members[0],a)).status,204);
    assert.equal((await act('lobby',members[0],a2)).body.members.length,8);
    assert.equal((await act('report',null,{status:'open',code:'456789',requiredMods:mods.slice(0,3)},hostHeader)).status,200);
    const launch=(await act('launch',members[0],a2)).body;
    assert.equal(launch.code,'456789');
    assert.equal(launch.room.requiredMods.length,3);
    const fingerprint=(await import('node:crypto')).createHash('sha256').update(launch.ticket).digest('hex');
    const access={code:'456789',connected:[fingerprint]};
    assert.equal((await act('access',members[0],access)).status,401);
    assert.deepEqual((await act('access',null,access,hostHeader)).body.allowed,[fingerprint]);
    const live=JSON.stringify((await act('lobby',ownerToken,adm)).body);
    for(const value of [fingerprint,launch.ticket,lobby.body.roomToken,'456789']) assert.ok(!live.includes(value));
    assert.equal((await act('kick',hostAToken,{...h,target:a2.seat})).status,204);
    assert.equal((await act('lobby',members[0],a2)).body.error.code,'room_kicked');
    assert.equal((await admit(members[0])).body.error.code,'room_kicked');
    assert.equal((await request(endpoint,members[0])).status,403);
    assert.equal((await request(endpoint,ownerToken)).body.room.status,'open');
    assert.deepEqual((await request('/api/v1/launcher/rooms',ownerToken)).body.items,[]);
    assert.equal((await act('launch',members[0],a2)).status,403);
    assert.deepEqual((await act('access',null,access,hostHeader)).body.allowed,[]);
    const replacement=await admit(members[6]);
    assert.equal(replacement.body.room.memberCount,8);
    assert.equal(replacement.body.code,null);
    run('UPDATE launcher_room_members SET lease_until=1 WHERE seat=?',replacement.body.seat);
    assert.equal((await act('lobby',hostAToken,h)).body.members.length,7);
    const adminGame=(await act('launch',ownerToken,adm)).body;
    const kickHash=(await import('node:crypto')).createHash('sha256').update(adminGame.ticket).digest('hex');
    assert.deepEqual((await act('access',null,{...access,kick:kickHash},hostHeader)).body.allowed,[]);
    assert.equal((await act('lobby',ownerToken,adm)).body.error.code,'room_kicked');
    assert.equal((await act('leave',hostAToken,h)).status,204);
    assert.equal((await request(endpoint,hostAToken)).status,410);
    for(const table of ['members','chat','kicks']) assert.equal(one('SELECT count(*) AS n FROM launcher_room_'+table+' WHERE room_id=?',lobbyId).n,0);
    assert.equal((await act('access',null,access,hostHeader)).status,410);

    const openapi=await app.request(base+'/docs/community/openapi.json');
    const spec=await openapi.json();
    assert.deepEqual(spec.paths['/api/v1/launcher/rooms'].get.security,[{AppBearer:[]},{WebCookie:[],CSRF:[]}]);
    assert.deepEqual(spec.paths['/api/v1/launcher/rooms/{id}'].get.security,spec.paths['/api/v1/launcher/rooms'].get.security);
    assert.deepEqual(spec.paths['/api/v1/launcher/rooms/{id}/report'].post.security,[{RoomToken:[]}]);

    for(const action of ['chat','lobby','ready','kick','launch','leave'])
      assert.deepEqual(spec.paths['/api/v1/launcher/rooms/{id}/'+action].post.security,[{AppBearer:[]},{WebCookie:[],CSRF:[]}]);
    assert.deepEqual(spec.paths['/api/v1/launcher/rooms/{id}/access'].post.security,[{RoomToken:[]}]);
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
