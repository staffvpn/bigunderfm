import { describe, expect, it } from 'vitest'
import { poolFor, type RTrack, type RFolder, type RSlot } from './rotation'
const folders:RFolder[]=[{id:'day',name:'День',kind:'mood'},{id:'night',name:'Ночь',kind:'mood'},{id:'show-demo',name:'Demo',kind:'show'},{id:'open-rotation',name:'Предложка',kind:'mood'}]
const slot=(folderId:string):RSlot=>({id:folderId,folderId,title:folderId,days:'1234567',startMinute:0,endMinute:60,priority:0})
const t=(id:string,folderIds:string[]):RTrack=>({id,title:id,artist:'Artist',duration:180,kind:'track',isHit:false,createdAt:0,folderIds})
describe('Open rotation editorial grouping',()=>{
  const tracks=[t('open',['open-rotation']),t('demo',['show-demo']),t('night',['night','open-rotation']),t('unfiled',[])]
  it('lets open-only tracks play in ordinary slots',()=>expect(poolFor(slot('day'),tracks,folders).map(x=>x.id)).toEqual(['open','unfiled']))
  it('respects additional mood assignment',()=>expect(poolFor(slot('night'),tracks,folders).map(x=>x.id)).toEqual(['open','night','unfiled']))
  it('does not inject open rotation tracks into a planned show',()=>expect(poolFor(slot('show-demo'),tracks,folders).map(x=>x.id)).toEqual(['demo']))
})
