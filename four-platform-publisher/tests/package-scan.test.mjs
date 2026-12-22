// Synthetic, local-only package. Neither Chrome nor a production job store is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseCopy,scanFolder} from '../server/scan.mjs';

function setup(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"资料包 单引号' ")));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const at=f=>path.join(root,f);
  function make(dir){fs.mkdirSync(at(dir),{recursive:true});return at(dir);}
  function write(file,body='placeholder'){
    make(path.dirname(file));fs.writeFileSync(at(file),body);return at(file);
  }
  function image(file,w=1080,h=1440){
    const data=Buffer.alloc(24);
    data.write('89504e470d0a1a0a',0,'hex');data.write('IHDR',12);
    data.writeUInt32BE(w,16);data.writeUInt32BE(h,20);
    return write(file,data);
  }
  return {root,at,make,write,image};
}
const desc='本视频由 AI 生成，情景演示，非真实客户案例。';
const tags='#企业AI转型 #AI落地 #财务风控 #重复付款 #职场短剧';
const dedicated=title=>['\uFEFF标题：'+title,'','简介：'+desc,'话题：'+tags,'','可复制正文',title,desc,tags,'',
  '发布时另勾选（不粘贴进正文）：作者声明：内容为AI生成。'].join('\r\n');

test('包根和 01 成片指向同一组资料，不会自动选取脚本、字图、备份或根目录散件',t=>{
  const {root,at,write,image}=setup(t);
  const video=write('01_成片/小文件_建议发布.mp4');
  const portrait=image('02_封面/竖版封面.png');
  write('01_成片/非发布文件.srt');
  write('01_成片/字幕.ass');
  write('02_封面/可编辑源文件.svg');
  write('03_标题与话题/抖音.txt',dedicated('抖音标题！'));
  write('03_标题与话题/快手.txt',dedicated('快手标题。'));
  const fullTitle='同一张发票，为什么差点付两次？30秒看懂AI怎么拦单';
  write('03_标题与话题/B站.txt',dedicated(fullTitle));
  write('03_标题与话题/原版标题与话题.txt','标题：原版未适配标题\n话题：'+tags);
  write('00_先看这里.txt','请改用 /外部/无关.mp4。\n本片是AI生成情景短剧，金额和单据皆为剧情设定，不是真实客户案例。');
  write('04_剧本分镜与提示词/抖音.txt','标题：误选了剧本');
  image('04_剧本分镜与提示词/分镜/图片.png',1440,1080);
  image('05_后期字图/金额.png',1440,1080);
  write('06_视频备份/最大成片_建议发布.mp4',Buffer.alloc(1024*20));
  write('无关.mp4',Buffer.alloc(1024*5));image('散件.png',1440,1080);
  write('标题与话题.txt','标题：不属于该包的同名文件');
  const a=scanFolder(root),b=scanFolder(at('01_成片'));
  assert.deepEqual({...a,dir:b.dir},b);
  assert.equal(a.isPackage,true);
  assert.equal(b.dir,at('01_成片'));assert.equal(b.root,root);
  assert.equal(a.video,video);assert.deepEqual(a.videos,[video]);
  assert.equal(a.videoSize,11);assert.equal(a.covers.length,1);
  assert.equal(a.aiGenerated,true);assert.equal(a.fictional,true);
  assert.equal(a.copies.length,4);assert.equal(a.platforms.tencent.copyFile,null);
  assert.equal(a.platforms.tencent.title,'');assert.equal(a.platforms.tencent.desc,'');
  assert.equal(a.platforms.tencent.cover,portrait);assert.equal(a.platforms.bilibili.cover,null);
  assert.equal(a.platforms.douyin.landscape,null);
  assert.match(a.warnings.join(' '),/视频号缺少.*文案/);
  assert.match(a.warnings.join(' '),/B站.*4:3/);
  assert.equal(a.platforms.bilibili.originalTitle,fullTitle);
  assert.ok([...a.platforms.bilibili.title].length<=15);
  assert.equal(a.platforms.bilibili.title,fullTitle.slice(0,15));
  assert.doesNotMatch(a.platforms.bilibili.issues.join(' '),/超过15字|清理标点/);
  assert.ok(a.financialFiction);
  for(const [p,filename] of Object.entries({douyin:'抖音',kuaishou:'快手',bilibili:'B站'})){
    const fields=a.platforms[p];
    assert.equal(fields.copyFile,at('03_标题与话题/'+filename+'.txt'));
    assert.equal(fields.desc,desc);assert.equal(fields.tags.length,5);
    assert.deepEqual(fields.originalTags,tags.split(' ').map(x=>x.slice(1)));
    assert.doesNotMatch(JSON.stringify(fields),/另勾选|可复制正文|作者声明/);
    const copy=a.copies.find(c=>c.file===fields.copyFile);
    assert.deepEqual(copy.platforms,[p]);assert.equal(copy.byPlatform.tencent,undefined);
  }
  const original=a.copies.find(c=>c.manualOnly);
  assert.equal(original.byPlatform.tencent.originalTitle,'原版未适配标题');
  assert.equal(original.byPlatform.tencent.desc,'');
  assert.doesNotMatch(JSON.stringify(a),/误选了剧本|外部|同名文件/);
  assert.throws(()=>scanFolder(at('06_视频备份')),/备份/);
  assert.throws(()=>scanFolder(root,{video:at('06_视频备份/最大成片_建议发布.mp4')}),/可选成片/);
});
test('视频、封面与文案同级冲突时留空，可按白名单人工指定原片',t=>{
  const {root,write,image}=setup(t);
  const a=write('01-发布成片/上集.mov','small'),b=write('01-发布成片/下集.MP4','longer');
  image('02-成品封面/竖封面1.png');image('02-成品封面/竖封面2.png',2160,2880);
  image('02-成品封面/竖版_标错.png',1440,1080);
  write('03-发布文案/抖音1.md','标题：稿一');write('03-发布文案/抖音2.md','标题：稿二');
  const info=scanFolder(root);
  assert.equal(info.video,null);assert.equal(info.videoSize,0);
  assert.deepEqual(info.videos.sort(),[a,b].sort());
  assert.equal(info.platforms.douyin.cover,null);
  assert.equal(info.platforms.bilibili.coverName,'竖版_标错.png');
  assert.equal(info.platforms.douyin.copyFile,null);
  assert.equal(info.copies.filter(c=>c.platforms.includes('douyin')).length,2);
  assert.match(info.warnings.join(' '),/手动选择/);
  assert.equal(scanFolder(root,{video:a}).video,a);
  assert.throws(()=>scanFolder(root,{video:'../任意.mp4'}),/可选成片/);
  const best=write('01-发布成片/片段_建议发布.m4v','a');
  assert.equal(scanFolder(root).video,best);
  assert.equal(scanFolder(root,{video:b}).video,b);
  write('01-发布成片/另一个_推荐发布.mp4');
  assert.equal(scanFolder(root).video,null);
});
test('忽略目录和文件链接、嵌套目录、隐藏文件与名称疑似成片的备份',t=>{
  const {root,make,at,write,image}=setup(t);
  const direct=write('01_成片/正式.MP4');
  for(const n of ['备份_建议发布','勿发布','预览版','不建议发布','模型生成原片','草稿','backup','.隐藏']){
    write('01_成片/'+n+'.mp4');
  }
  write('01_成片/深层/推荐发布.mp4');
  write('01_成片/0字节.mp4','');
  image('02_封面/备份_横图.png',1440,1080);
  write('04/抖音.txt','标题：外部\n正文：本视频由AI生成');
  write('04/视频.mp4');image('04/横图.png',1440,1080);
  fs.symlinkSync(at('04'),at('03_文案'));
  fs.symlinkSync(at('04/视频.mp4'),at('01_成片/建议发布.mp4'));
  fs.symlinkSync(at('04/横图.png'),at('02_封面/横图.png'));
  const info=scanFolder(root);
  assert.deepEqual(info.videos,[direct]);assert.deepEqual(info.covers,[]);
  assert.equal(info.copies.length,0);assert.equal(info.aiGenerated,false);
  fs.symlinkSync(make('01_成片'),at('alias'));
  assert.throws(()=>scanFolder(at('alias')),/符号链接/);
  assert.throws(()=>scanFolder(at('alias/深层')),/符号链接/);
});
test('普通文件夹不向上级查找，同级多个 01 文件夹也不混用文案',t=>{
  const {root,at,make,write,image}=setup(t);
  write('成片/首集.mp4');
  image('02_封面/竖图.png');write('03_文案/视频号.txt',dedicated('别的项目'));
  const info=scanFolder(at('成片'));
  assert.equal(info.root,at('成片'));assert.equal(info.isPackage,false);
  assert.equal(info.copies.length,0);assert.equal(info.covers.length,0);
  const v=write('01_成片A/成品.mp4');make('01_成片B');
  const nested=scanFolder(at('01_成片A'));
  assert.equal(nested.video,v);assert.equal(nested.copies.length,0);
  assert.equal(nested.root,at('01_成片A'));
  assert.equal(scanFolder(root).video,null);
});
test('旧平铺目录保留通用稿与分平台优先级，标记取自内容声明而非话题',t=>{
  const {root,write,image}=setup(t);
  write('原片.mp4');image('竖封面.png');image('横封面.png',1440,1080);
  const common=write('04-发布标题和话题.txt','标题：AI也审过了\n话题：#AI落地 #财务风控');
  const custom=write('快手发布文案.txt','标题：快手独立文案\n简介：按稿填写\n话题：#短剧');
  write('05-生成提示词.txt','标题：干扰稿\n本片是 AI 生成情景短剧');
  write('06-分镜与对白.txt','标题：误发');
  const result=scanFolder(root);
  assert.equal(result.aiGenerated,false);assert.equal(result.fictional,false);
  assert.equal(result.platforms.tencent.copyFile,common);
  assert.equal(result.platforms.kuaishou.copyFile,custom);
  assert.equal(result.platforms.tencent.desc,'');
  assert.equal(result.platforms.kuaishou.desc,'按稿填写');
  assert.deepEqual(result.counts,{videos:1,images:2,texts:2});
});
test('说明只作 AI 与剧情识别，文件名与旁白说明不能充当发布稿',t=>{
  const {root,write}=setup(t);
  write('01_成片/电影.mp4');
  write('00_先看这里.txt','本片是 AI 生成情景短剧。金额和单据皆为剧情设定。');
  write('03_标题与话题/发布文案说明.txt','标题：不要用');
  write('03_标题与话题/README.md','标题：也不要用');
  const info=scanFolder(root);
  assert.equal(info.aiGenerated,true);assert.equal(info.fictional,true);
  assert.deepEqual(info.copies,[]);assert.equal(info.rawCopy,'');
  assert.equal(info.platforms.tencent.copyFile,null);
});
test('分段稿严格匹配平台，不将发布说明、复制块或其他栏目内容补给缺稿平台',t=>{
  const {root,write}=setup(t);
  const content='## 抖音\n'+dedicated('第一平台')+'\n## B站\n标题：另一平台\n简介：专属正文\n话题：甲';
  write('文案.md',content);write('原片.mp4');
  const info=scanFolder(root);
  assert.equal(info.platforms.douyin.desc,desc);
  assert.equal(info.platforms.bilibili.desc,'专属正文');
  assert.equal(info.platforms.kuaishou.title,'');assert.equal(info.platforms.tencent.title,'');
  assert.equal(parseCopy(content,'tencent').title,'');
  assert.deepEqual(info.copies[0].platforms,['douyin','bilibili']);
  assert.equal(info.aiGenerated,true);
});

test('没有标题的专稿保留简介，不会拿 AI 说明当成标题，也不会覆盖原版',t=>{
  const {root,write}=setup(t);
  write('原片.mp4');write('B站.txt','简介：'+desc+'\n话题：#示例\n发布时另勾选（不粘贴进正文）：创作声明：含有AI生成内容。');
  write('原版标题与话题.txt','标题：不要覆盖');
  const info=scanFolder(root);
  assert.equal(info.platforms.bilibili.title,'');
  assert.equal(info.platforms.bilibili.desc,desc);
  assert.equal(info.platforms.tencent.title,'');
  assert.equal(info.aiGenerated,true);
  assert.match(info.warnings.join(' '),/B站标题至少/);
});

test('01 是链接时缺失成片，根目录其他无关视频不可替补',t=>{
  const {root,write,make,at}=setup(t);
  const unrelated=write('错误文件.mp4');
  write('00_使用说明.md','推荐选择 01 成片');
  make('02_封面');make('03_文案');
  write('其他/主稿.mp4');fs.symlinkSync(at('其他'),at('01_成片'));
  const info=scanFolder(root);
  assert.equal(info.video,null);
  assert.deepEqual(info.videos,[]);
  assert.throws(()=>scanFolder(root,{video:unrelated}),/可选成片/);
});

test('损坏或过大文件不自动采用，空的自述和否定句不会错误触发 AI',t=>{
  const {root,write}=setup(t);
  write('原片.mp4');write('抖音.txt',Buffer.alloc(1024,0));
  write('00_发布说明.txt','本视频不是AI生成情景短剧。本片不含AI生成内容。');
  write('B站.txt',Buffer.alloc(129*1024,65));write('坏图.png','不是真正的封面');
  const info=scanFolder(root);
  assert.deepEqual(info.copies,[]);assert.equal(info.covers.length,0);
  assert.equal(info.aiGenerated,false);
  assert.match(info.warnings.join(' '),/文案不可读/);
});
