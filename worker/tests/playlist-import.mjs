import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { discoverPlaylist, parseSnapshot, classifyGenre, approvedAudio, runScheduledImport, PLAYLIST_ID, IMPORT_INTERVAL_MS } from '../src/playlistImport.ts'

function fixture() {
  const db=new DatabaseSync(':memory:')
  db.exec('pragma foreign_keys=on')
  for(const name of ['0001_init.sql','0007_rotation.sql','0015_playlist_import.sql']) db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'))
  const DB={prepare(sql) {let args=[];const st=db.prepare(sql);return {bind(...a){args=a;return this},async first(){return st.get(...args)??null},async all(){return {results:st.all(...args)}},async run(){return {meta:{changes:Number(st.run(...args).changes)}}}}},async batch(stmts){db.exec('begin');try{let results=[];for(const s of stmts)results.push(await s.run());db.exec('commit');return results}catch(e){db.exec('rollback');throw e}}}
  const objects=new Map()
  const env={DB,MEDIA:{head: async key=>objects.get(key)??null}}
  return {env,db,objects}
}
const own={id:'own-1',title:'Hermitage 2',artist:'TEESONER',genre:'lo-fi',approvedAudio:{key:'playlist-import/audio/hermitage.mp3',duration:180,rights:'broadcast-approved'}}
const now=1800000000000
test('validation rejects incomplete or duplicate snapshot and unsafe media keys',()=>{
  assert.throws(()=>parseSnapshot({playlistId:PLAYLIST_ID,complete:false,tracks:[own]}))
  assert.throws(()=>parseSnapshot({playlistId:PLAYLIST_ID,complete:true,tracks:[own,own]}))
  assert.equal(approvedAudio({...own,approvedAudio:{...own.approvedAudio,key:'tracks/existing.mp3'}}),false)
  assert.equal(approvedAudio({...own,approvedAudio:{...own.approvedAudio,rights:'unknown'}}),false)
  assert.equal(classifyGenre('dark jazz'),'night')
  assert.equal(classifyGenre('unknown'),null)
})
test('metadata queue and approved R2 audio, 72h dedupe and automatic folder',async()=>{
  const {env,db,objects}=fixture()
  let calls=0
  const read=async()=>{calls++;return [own,{id:'pending',title:'Other',artist:'Artist'}]}
  assert.equal(await discoverPlaylist(env,read,now),2)
  assert.equal(db.prepare('select count(*) n from tracks').get().n,0)
  objects.set(own.approvedAudio.key,{size:12345,httpMetadata:{contentType:'audio/mpeg'}})
  assert.equal(await discoverPlaylist(env,read,now+IMPORT_INTERVAL_MS-1),0)
  assert.equal(calls,1)
  await discoverPlaylist(env,read,now+IMPORT_INTERVAL_MS)
  assert.equal(db.prepare('select count(*) n from tracks').get().n,1)
  assert.equal(db.prepare('select folder_id from folder_tracks').get().folder_id,'morning')
  assert.equal(db.prepare('select status from playlist_import_items where external_id=?').get(own.id).status,'imported')
  await discoverPlaylist(env,read,now+2*IMPORT_INTERVAL_MS)
  assert.equal(db.prepare('select count(*) n from tracks').get().n,1)
  await discoverPlaylist(env,async()=>[],now+3*IMPORT_INTERVAL_MS)
  assert.equal(db.prepare('select count(*) n from tracks').get().n,1)
})
test('existing library track is not duplicated, disabled source makes no calls',async()=>{
  const {env,db,objects}=fixture()
  assert.equal(await runScheduledImport(env,now),0)
  db.prepare('insert into tracks(id,title,artist,file_path,duration_seconds,file_size_bytes) values (?,?,?,?,?,?)').run('existing','Hermitage 2','TEESONER','tracks/existing.mp3',180,12345)
  objects.set(own.approvedAudio.key,{size:12345,httpMetadata:{contentType:'audio/mpeg'}})
  await discoverPlaylist(env,async()=>[own],now)
  assert.equal(db.prepare('select count(*) n from tracks').get().n,1)
  assert.equal(db.prepare('select status from playlist_import_items').get().status,'skipped')
})
test('failed provider is retried after one hour, not recorded as success',async()=>{
 const {env,db}=fixture()
 await assert.rejects(discoverPlaylist(env,async()=>{throw new Error('offline')},now))
 assert.equal(db.prepare('select last_success_at from playlist_import_state').get().last_success_at,null)
 let calls=0
 const read=async()=>{calls++;return []}
 await discoverPlaylist(env,read,now+1000)
 assert.equal(calls,0)
 await discoverPlaylist(env,read,now+3600000)
 assert.equal(calls,1)
})
