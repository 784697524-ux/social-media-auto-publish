import asyncio
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import io
import tempfile
import time
import json
import unittest
from unittest.mock import patch
from pathlib import Path
from types import SimpleNamespace
from publish_all import classify, digest, execute, exclusive, inspect_job, write_json, desktop, fingerprint, options, plan

class Jobs(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(prefix='中文 目录 ')
        self.addCleanup(work.cleanup)
        self.base = Path(work.name)
        self.video = self.base / '原片.mp4'
        self.video.write_bytes(b'offline placeholder')
        self.key = digest(self.video)
        self.path = self.base / self.key
        self.path.mkdir()
        self.a = SimpleNamespace(video=self.video, landscape=None, require_tencent_landscape=False, receipt=None, prepare_only=False)
        self.calls = []
    def run_fake(self, results):
        cmds = {p: SimpleNamespace(platform=p, file=self.video, title='测试标题') for p in results}
        def mock(c):
            self.calls.append(c.platform)
            if results[c.platform] is not None:
                write_json(c.receipt,results[c.platform])
        return execute(self.a,cmds,mock,root=self.base)
    def test_mixed_actions(self):
        fields = dict(title="本地模拟标题", desc="", tags=[])
        payload = dict(mode="mixed", video=str(self.video), sha256=self.key,
                       targets=dict(douyin=dict(fields,action="prepare"),kuaishou=dict(fields,action="publish")))
        a,commands = desktop(payload)
        self.assertTrue(commands["douyin"].prepare_only)
        self.assertFalse(commands["kuaishou"].prepare_only)
        def fake(cmd):
            receipt = (dict(ok=True,prepared_only=True,submitted=False,fields={"title":cmd.title})
                       if cmd.prepare_only else dict(ok=True,submitted=True,accepted=True,stage="received",
                                 upload_attempted=True,fields={"title":cmd.title},
                                 submission_response=dict(method="POST",status=200,result=1,
                                     path="/rest/cp/works/video/pc/isolation/submit")))
            write_json(cmd.receipt,receipt)
        result = execute(a,commands,fake,root=self.base)
        self.assertTrue(result["channels"]["douyin"]["prepare"])
        self.assertFalse(result["channels"]["kuaishou"]["prepare"])
        self.assertEqual(result["channels"]["douyin"]["state"],"prepared")
        self.assertTrue(result["complete"],result)
        del payload["targets"]["douyin"]["action"]
        with self.assertRaises(ValueError):
            desktop(payload)

    def test_protected(self):
        (self.path/'confirmed-kuaishou').touch()
        rows = dict(douyin=dict(ok=True,stage='clicked',clicked=True,submitted=None),kuaishou=None,
                    tencent=None,bilibili=dict(ok=True,submitted=True,published=True,verified_in_list=True,bvid='BV1'))
        first = self.run_fake(rows)
        self.assertEqual(first['channels']['tencent']['state'],'uncertain')
        self.assertEqual(first['received'],1)
        self.assertEqual(first['clicked'],1)
        self.run_fake(rows)
        self.assertEqual(self.calls,['douyin','tencent','bilibili'])
    def test_concurrency(self):
        with exclusive(self.base):
            with self.assertRaises(RuntimeError):
                self.run_fake({'douyin':None})
        self.assertEqual(self.calls,[])
    def test_retry_only_verified_failure(self):
        self.run_fake({'tencent':dict(ok=False,submitted=False),'bilibili':None})
        self.run_fake({'tencent':dict(ok=False,submitted=False),'bilibili':None})
        self.assertEqual(self.calls,['tencent','bilibili','tencent'])
    def test_no_false_success(self):
        self.assertEqual(classify('kuaishou',dict(ok=True,submitted=True,published=True),False),'uncertain')
        self.assertEqual(classify('tencent',dict(ok=True,submitted=True,object_id='1'),False),'uncertain')
        self.assertEqual(classify('bilibili',dict(ok=True,submitted=False,prepared_only=True,fields={'title':'a'}),True),'prepared')
    def test_platform_selection(self):
        a,cmds=desktop(dict(video=str(self.video),sha256=self.key,mode='dry',
             targets={'douyin':dict(title='短标题',desc='--prepare-only',tags=[])}))
        self.assertTrue(a.dry_run)
        self.assertEqual(list(cmds),['douyin'])
        self.assertEqual(cmds['douyin'].desc,'--prepare-only')
    def prepare_store(self, receipt):
        name='papa童装（江阴八佰伴店）'
        payload=dict(video=str(self.video),sha256=self.key,mode='prepare',
                     targets={'douyin':dict(title='外婆一把挡住镜头 这张全家福',desc='',tags=['papa童装'],
                                            location='  '+name+'　')})
        a,cmds=desktop(payload)
        def fake(cmd):
            self.assertTrue(cmd.prepare_only)
            self.assertFalse(hasattr(cmd, 'location_address'))
            self.assertFalse(hasattr(cmd, 'location_first_result'))
            self.assertEqual(cmd.location,name)
            self.calls.append(cmd.platform)
            write_json(cmd.receipt, receipt)
        result=execute(a,cmds,fake,root=self.base)
        # 重试时不得重新上传已填表作品，包括门店仍待核对的情况。
        execute(a,cmds,fake,root=self.base)
        self.assertEqual(self.calls,['douyin'])
        return result['channels']['douyin']

    def test_cover_confirmation_holds_existing_editor(self):
        receipt=dict(ok=False,submitted=False,stage='cover',err='cover_unverified',
                     confirmation_required=True,confirmation_kind='douyin_cover',
                     fields={'pending_cover':'横封面'},detail='横封面未确认')
        item=self.prepare_store(receipt)
        self.assertEqual(item['state'],'confirmation_required')
        self.assertEqual(item['detail'],'横封面未确认')
        self.assertEqual(classify('douyin',dict(receipt,clicked=True),False),'uncertain')
        self.assertEqual(classify('douyin',dict(receipt,submitted=None),True),'uncertain')

    def test_cover_without_location_stays_protected(self):
        response=dict(ok=False,submitted=False,stage='cover',err='cover_unverified',
                      confirmation_required=True)
        for _ in range(2):
            result=self.run_fake({'douyin':response})
            self.assertEqual(result['channels']['douyin']['state'],'confirmation_required')
            self.assertFalse(result['complete'])
        self.assertEqual(self.calls,['douyin'])

    def test_location_prepared_receipt(self):
        store=dict(verified=True,name='papa童装(江阴八佰伴店)',address='示例地址',match='first_result')
        item=self.prepare_store(dict(ok=True,prepared_only=True,submitted=False,fields={'title':'测试'},location=store))
        self.assertEqual(item['state'],'prepared')
        self.assertEqual(item['location'],store)
        self.assertIn('已选首条结果',item['detail'])
        self.assertIn(store['name'],item['detail'])
        self.assertIn(store['address'],item['detail'])

    def douyin_args(self, *flags):
        return options(['--only', 'douyin', *flags, '--', str(self.video), '本地位置测试', ''])

    def test_location_name_only_and_legacy_options(self):
        from sau_cli import build_parser
        from sau_commands import douyin
        name = '江阴八佰伴'
        legacy = ['--location-address', '旧地址', '--location-first-result']
        flags = ['--location', '  ' + name + '　']
        clean = plan(self.douyin_args(*flags))['douyin']
        old = plan(self.douyin_args(*flags, *legacy))['douyin']
        target = dict(title=clean.title, desc='', tags=[], location=name, locationAddress='旧地址', firstResult=True)
        _, cmds = desktop(dict(video=str(self.video), sha256=self.key, mode='publish', targets={'douyin':target}))
        self.assertEqual(vars(clean), vars(old))
        self.assertEqual(vars(clean), vars(cmds['douyin']))
        parser = build_parser()
        args = ['douyin', 'upload-video', '--account', 'offline', '--title', clean.title,
                '--file', str(self.video), '--prepare-only']
        with patch.object(douyin, 'publish_douyin_video', return_value={'prepared_only':True}) as fake, \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            for extra in ([], legacy):
                cmd = parser.parse_args([*args, *flags, *extra])
                self.assertEqual(asyncio.run(douyin.run(cmd)), 0)
                self.assertEqual(fake.call_args.kwargs['location'], {'name':name})
                self.assertEqual(fingerprint(cmd, {}), fingerprint(parser.parse_args([*args, *flags]), {}))
            self.assertEqual(fake.call_count, 2)
            for invalid in (legacy, ['--location-address', ''], ['--location-first-result'],
                            ['--location', '　'], [*flags, '--product-id', '1234567890'],
                            [*flags, '--product-search', '门店']):
                self.assertEqual(asyncio.run(douyin.run(parser.parse_args(args + invalid))), 2)
            self.assertEqual(fake.call_count, 2)

    def test_location_validation_before_dispatch(self):
        product = ['--product-id', '1234567890', '--product-search', '商品', '--product-price', '99',
                   '--product-stores', '2', '--promotion-title', '标题']
        self.assertEqual(self.douyin_args(*product).product_id, '1234567890')
        with redirect_stderr(io.StringIO()):
            for invalid in (['--location', '  '], ['--location', ''], ['--location-address', '旧地址'],
                            ['--location-first-result'], [*product, '--location', '门店']):
                with self.assertRaises(SystemExit):
                    self.douyin_args(*invalid)
        for extra in ({'locationAddress':'旧地址'}, {'firstResult':True}, {'location':'　'}, {'location':True}):
            target = dict(title='本地位置测试', desc='', tags=[], **extra)
            with self.assertRaises(ValueError):
                desktop(dict(video=str(self.video), sha256=self.key, mode='publish', targets={'douyin':target}))

    def test_location_publish_retains_verified_address_and_match(self):
        a = self.douyin_args('--location', '江阴八佰伴')
        store = dict(name='江阴八佰伴', address='示例街道', match='exact', verified=True)
        def fake(cmd):
            self.calls.append(cmd.platform)
            write_json(cmd.receipt, dict(ok=True, stage='clicked', clicked=True, submitted=None, location=store))
        for _ in range(2):
            result = execute(a, plan(a), fake, root=self.base)
            item = result['channels']['douyin']
            self.assertEqual(item['state'], 'clicked')
            self.assertEqual(item['location'], store)
            self.assertIn('名称完全匹配', item['detail'])
            self.assertIn(store['address'], item['detail'])
        self.assertEqual(self.calls, ['douyin'])

    def test_legacy_douyin_fingerprints_stay_protected(self):
        for name, address, first in [('', '', False), ('门店', '', False), ('门店', '', True),
                                     ('门店', '示例街道', False), ('门店', '无法还原的旧地址', False)]:
            a = self.douyin_args('--location', name) if name else self.douyin_args()
            cmds = plan(a)
            # Reproduce a pre-upgrade hash independently, with the original defaults.
            fields = {k: digest(v) if isinstance(v, Path) else v for k, v in vars(cmds['douyin']).items()
                      if k not in ('session', 'receipt', 'prepare_only')}
            fields.update(location=name, location_address=address, location_first_result=first)
            old_hash = hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()
            path = self.path / 'summary.json'
            item = dict(state='clicked', prepare=False, fingerprint=old_hash, receipt=str(self.path / 'douyin-old.json'))
            if name:
                item['location'] = dict(name=name, address='示例街道', verified=True)
            write_json(path, dict(schema='social-publish/1', video_sha256=self.key, channels={'douyin':item}))
            result = execute(a, cmds, self.calls.append, root=self.base)
            self.assertEqual(result['conflicts'], ['douyin'] if address == '无法还原的旧地址' else [])
            self.assertEqual(result['channels']['douyin'], item)
            other = self.douyin_args('--location', '另一门店')
            self.assertEqual(execute(other, plan(other), self.calls.append, root=self.base)['conflicts'], ['douyin'])
        self.assertEqual(self.calls, [])

    def test_location_absent_on_new_task(self):
        item=self.prepare_store(dict(ok=True,prepared_only=True,submitted=False,fields={'title':'测试'}))
        self.assertEqual(item['state'],'confirmation_required')
        self.assertEqual(item['err'],'location_unverified')

    def test_location_not_selected(self):
        item=self.prepare_store(dict(ok=False,submitted=False,fields={'title':'测试'},err='location_tag_failed'))
        self.assertEqual(item['state'],'confirmation_required')
        self.assertIn('原抖音页',item['detail'])

    def test_auto_original_route(self):
        target=dict(title='本地模拟原创测试',desc='',tags=[],autoOriginal=True)
        payload=dict(video=str(self.video),sha256=self.key,targets={'tencent':target})
        for mode in ('publish','dry','prepare'):
            _,cmds=desktop(dict(**payload,mode=mode))
            cmd=cmds['tencent']
            self.assertEqual(getattr(cmd,'require_original',False),mode!='prepare')
            self.assertEqual(getattr(cmd,'auto_original',False),mode!='prepare')
            self.assertFalse(getattr(cmd,'direct_if_offered',False))
        target['directIfOffered']=True
        with self.assertRaises(SystemExit):
            desktop(dict(**payload,mode='dry'))

    def test_direct_does_not_require_original(self):
        target = dict(title='本地普通发表测试', desc='', tags=[], directIfOffered=True)
        _, cmds = desktop(dict(video=str(self.video), sha256=self.key, targets={'tencent':target}, mode='publish'))
        self.assertTrue(cmds['tencent'].direct_if_offered)
        self.assertFalse(getattr(cmds['tencent'], 'auto_original', False))
        self.assertFalse(getattr(cmds['tencent'], 'require_original', False))

    def test_missing_entry_is_not_a_submission(self):
        response = dict(ok=False, err='original_unconfirmed', submitted=False, stage='original',
                        confirmation_required=True, confirmation_kind='original_choice',
                        fields=dict(original_checked=False, original_required=True, original_entry='absent'))
        item = self.run_fake({'tencent':response})['channels']['tencent']
        self.assertEqual(item['state'], 'confirmation_required')
        self.assertEqual(item['original_entry'], 'absent')
        self.assertFalse(item['original_checked'])

    def paused(self):
        result = dict(ok=False,stage="confirmation_required",err="submission_uncertain",submitted=None,
                      confirmation_kind="original_choice",confirmation_required=True,
                      fields={"fields_verified":True,"title":"测试标题"})
        item = self.run_fake({"tencent": result})["channels"]["tencent"]
        self.a.retry_token = "1"*32
        proof=dict(sha256=self.key,receipt=item["receipt"],checksum=digest(Path(item["receipt"])),
                   token=self.a.retry_token,reviewed=int(time.time()),clear=True,account="测试账号")
        write_json(self.path/"tencent-review",proof)
        return proof

    def test_original_retry_once(self):
        proof = self.paused()
        old = Path(proof["receipt"])
        result = self.run_fake({"tencent":dict(ok=True,submitted=True,verified_in_list=True,object_id="mock")})
        item = result["channels"]["tencent"]
        self.assertEqual(item["previous_receipt"],str(old))
        self.assertEqual(item["reviewed_account"],"测试账号")
        self.assertEqual(digest(old),proof["checksum"])
        self.assertEqual(item["state"],"received")
        with self.assertRaises(ValueError):
            self.run_fake({"tencent":None})
        self.assertEqual(len(self.calls),2)

    def test_retry_protect_changed_and_stale(self):
        proof=self.paused()
        with self.assertRaises(ValueError):
            self.run_fake({"tencent":None,"douyin":None})
        for k,v in [("clear",False),("reviewed",0),("token","stale"),("sha256","old"),("checksum","old")]:
            write_json(self.path/"tencent-review",{**proof,k:v})
            with self.assertRaises(ValueError):
                self.run_fake({"tencent":None})
        raw=Path(proof["receipt"])
        write_json(raw,{**json.loads(raw.read_text()),"object_id":"existing"})
        write_json(self.path/"tencent-review",{**proof,"checksum":digest(raw)})
        with self.assertRaises(ValueError):
            self.run_fake({"tencent":None})
        self.assertEqual(len(self.calls),1)

    def test_failed_retry_preserves_uncertainty(self):
        proof=self.paused()
        item=self.run_fake({"tencent":dict(ok=False,submitted=False)})["channels"]["tencent"]
        self.assertEqual(item["receipt"],proof["receipt"])
        self.assertEqual(item["state"],"uncertain")
        with self.assertRaises(ValueError):
            self.run_fake({"tencent":None})
        self.assertEqual(len(self.calls),2)

    def test_original_receipt(self):
        received=dict(ok=True,submitted=True,verified_in_list=True,object_id='test',fields={'original_terms_checked':True})
        self.assertEqual(classify('tencent',received,False,True),'uncertain')
        received['fields']['original_checked']=True
        self.assertEqual(classify('tencent',received,False,True,True),'uncertain')
        received['fields'].update(original_checked=True,original_confirmed=True,original_source='dialog')
        self.assertEqual(classify('tencent',received,False,True,True),'received')
        self.assertEqual(classify('tencent',received,False,True),'received')
        self.assertEqual(self.run_fake({'tencent':received})['channels']['tencent']['original_confirmed'],True)

if __name__=='__main__':unittest.main()
