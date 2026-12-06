#!/usr/bin/env python3
"""Offline transport and orchestration checks; no real application or network is accessed."""
import contextlib
import base64
import hashlib
import importlib.util
import io
import json
import os
import sys
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import urllib.error

ROOT = Path(os.environ.get('MNKB_TEST_ROOT', Path(__file__).resolve().parents[1]))
sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location('mnkb_organization_cli', ROOT / 'tools/organization-plan.py')
cli = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cli)
REAL_CORE = cli.core


def hash_json(value, kind='hash'):
    if kind == 'hashes': return [hash_json(item) for item in value]
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def snapshot():
    return {'schema': 'mnkb.organization-snapshot.v2', 'studySetId': 'STUDY', 'complete': True,
            'revision': '0' * 64, 'roots': ['ROOT'], 'nodes': [
                {'id': 'ROOT', 'parentId': None, 'children': ['CARD'], 'title': 'root', 'contentDigest': '1' * 64},
                {'id': 'CARD', 'parentId': 'ROOT', 'children': [], 'title': '', 'contentDigest': '2' * 64}],
            'archive': {'ROOT': {}, 'CARD': {}}}


def plan():
    return {'schema': 'mnkb.organization-plan.v1', 'requestId': 'PLAN', 'studySetId': 'STUDY', 'before': snapshot(),
            'operations': [{'op': 'rename', 'noteId': 'CARD', 'title': '测度空间 (X, Σ, μ)'}]}


class FakeBridge:
    def __init__(self, directory):
        self.directory = directory
        self.invocations = []
        self.actions = []
        self.receipts = {}
        self.snapshot_creations = 0
        self.card_batches = 0
        self.transport_error = None
        self.export_error = None
        self.write_results = True
        self.tamper = None

    def call(self, route, body=None):
        if route == '/context':
            return {'studySet': {'topicid': 'STUDY'}, 'selectedNotes': [{'noteid': 'CARD'}]}
        if route == '/study-sets/STUDY/snapshots':
            if body is not None:
                self.snapshot_creations += 1
                return {'topicid': 'STUDY', 'snapshotId': 'RECOVERY'}
            return {'items': [{'snapshotId': 'RECOVERY', 'restorable': True}]}
        raise AssertionError(route)

    def write_snapshot(self, value):
        path = self.directory / 'snapshot.json'
        previous = path.stat().st_mtime_ns if path.exists() else 0
        path.write_text(json.dumps(value))
        if path.stat().st_mtime_ns == previous:
            os.utime(path, ns=(previous + 1000000, previous + 1000000))

    def invoke(self, note, command, progress=None):
        self.invocations.append(command)
        if command == 'mnkbOrganizationExport':
            self.write_snapshot(snapshot())
            if self.export_error:
                raise self.export_error
            return {'ran': True}
        request = cli.load(self.directory / 'request.json')
        self.actions.append(request['action'])
        action = request['action']
        if action == 'identity':
            payload = {'schema':'mnkb.organization-identity.v1','studySetId':'STUDY','databaseFolder':str(self.directory.resolve().parent.parent)}
        elif action == 'status':
            payload = self.receipts.get(request['receiptId'])
        elif action == 'preview':
            payload = {'schema': 'mnkb.organization-preview.v1', 'requestId': request['plan']['requestId'],
                       'studySetId': 'STUDY', 'planHash': hash_json(request['plan'])}
        elif action == 'apply':
            p = request['plan']
            backup = self.directory / 'receipts' / (p['requestId'] + '.before.json'); backup.parent.mkdir(exist_ok=True); backup.write_text(json.dumps(p['before']))
            if p['requestId'] not in self.receipts:
                self.card_batches += 1
                self.receipts[p['requestId']] = {'schema': 'mnkb.organization-receipt.v1', 'requestId': p['requestId'],
                    'studySetId': 'STUDY', 'planHash': hash_json(p), 'status': 'complete', 'index': {'status': 'complete'}}
            payload = self.receipts[p['requestId']]
        elif action == 'retryIndex':
            payload = self.receipts[request['receiptId']]
        else:
            raise AssertionError(action)
        result = {'schema': 'mnkb.organization-result.v1', 'requestId': request['requestId'],
                  'requestHash': hash_json(request), 'action': action, 'state': 'complete', 'result': payload}
        if self.tamper:
            self.tamper(result)
        if self.write_results:
            output = self.directory / 'results' / (request['requestId'] + '.json')
            output.parent.mkdir(exist_ok=True)
            output.write_text(json.dumps(result))
        if self.transport_error:
            raise self.transport_error
        return {'ran': True}


class OrganizationClientTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.bridge = FakeBridge(self.directory)
        self.patches = contextlib.ExitStack()
        self.patches.enter_context(mock.patch.object(cli, 'core', side_effect=hash_json))
        # Poll deadlines advance only when the synthetic transport waits.
        clock = mock.Mock(wraps=cli.time)
        clock.monotonic.return_value = 0.0
        def advance(seconds):
            clock.monotonic.return_value += seconds
        clock.sleep.side_effect = advance
        self.patches.enter_context(mock.patch.object(cli, 'time', clock))

    def tearDown(self):
        self.patches.close()
        self.temp.cleanup()

    def client(self):
        return cli.Client(self.bridge, self.directory, .01)

    def run_main(self, arguments):
        with mock.patch.object(cli, 'Bridge', return_value=self.bridge), contextlib.redirect_stdout(io.StringIO()) as output:
            code = cli.main(['--data-dir', str(self.directory)] + arguments)
        return code, json.loads(output.getvalue())

    def test_transport_failure_reconciles_once_without_resend(self):
        for error in [TimeoutError(), ConnectionError(), urllib.error.URLError('lost reply'), cli.PlanError('HTTP result lost')]:
            with self.subTest(error=type(error).__name__):
                self.bridge.transport_error = error
                before = len(self.bridge.invocations)
                result = self.client().send('apply', plan=plan(), recovery='RECOVERY')
                self.assertEqual(result['state'], 'complete')
                self.assertEqual(result['transportReconciliation']['resent'], False)
                self.assertEqual(len(self.bridge.invocations) - before, 1)
        self.assertEqual(self.bridge.card_batches, 1, 'simulated durable replay cannot write a second card batch')

    def test_unknown_completion_is_not_retried(self):
        self.bridge.transport_error = TimeoutError()
        self.bridge.write_results = False
        with self.assertRaisesRegex(cli.PlanError, 'Completion unknown.*not resent'):
            self.client().send('apply', plan=plan(), recovery='RECOVERY')
        self.assertEqual(len(self.bridge.invocations), 1)

    def test_export_timeout_reconciles_saved_snapshot_without_resend(self):
        self.bridge.export_error = TimeoutError()
        self.assertEqual(self.client().export(), snapshot())
        self.assertEqual(self.bridge.invocations, ['mnkbOrganizationExport'])

    def test_result_correlation_covers_transport_and_plan_payload(self):
        for tamper in [lambda r: r.update(requestHash='wrong'), lambda r: r.update(schema='other'),
                       lambda r: r.update(action='status'), lambda r: r.update(state='unknown'),
                       lambda r: r['result'].update(requestId='OTHER'), lambda r: r['result'].update(planHash='wrong'),
                       lambda r: r['result'].update(studySetId='OTHER'), lambda r: r.update(result=None)]:
            with self.subTest(tamper=tamper):
                self.bridge.tamper = tamper
                before = len(self.bridge.invocations)
                with self.assertRaisesRegex(cli.PlanError, 'correlation failed|payload is missing'):
                    self.client().send('preview', plan=plan())
                self.assertEqual(len(self.bridge.invocations) - before, 1)

    def test_status_without_receipt_is_valid_and_does_not_crash(self):
        code, summary = self.run_main(['status', 'MISSING'])
        self.assertEqual(code, 0)
        self.assertIsNone(summary['result'])
        self.assertEqual(self.bridge.card_batches, 0)

    def test_full_prepare_apply_and_replay_creates_one_recovery_point(self):
        changes, prepared = self.directory / 'changes.json', self.directory / 'plan.json'
        changes.write_text(json.dumps({'requestId': 'PLAN', 'operations': plan()['operations']}))
        code, _ = self.run_main(['prepare', '--changes', str(changes), '--output', str(prepared)])
        self.assertEqual(code, 0)
        for index in range(2):
            code, summary = self.run_main(['apply', str(prepared), '--confirm', '--output', str(self.directory / ('apply-' + str(index) + '.json'))])
            self.assertEqual(code, 0)
            self.assertEqual(summary['planRequestId'], 'PLAN')
            self.assertNotEqual(summary['transportRequestId'], 'PLAN')
        self.assertEqual(self.bridge.snapshot_creations, 1)
        self.assertEqual(self.bridge.card_batches, 1)
        self.assertEqual(self.bridge.actions, ['preview', 'status', 'preview', 'apply', 'status', 'apply'])

    def test_index_failure_is_not_reported_as_success(self):
        def failed_index(result):
            if result['action'] == 'apply':
                result['result']['index'] = {'status': 'failed', 'error': 'disk error'}
        self.bridge.tamper = failed_index
        source = self.directory / 'plan.json'; source.write_text(json.dumps(plan()))
        code, summary = self.run_main(['apply', str(source), '--confirm'])
        self.assertEqual(code, 2)
        self.assertEqual(summary['indexError'], 'disk error')
        self.assertEqual(self.bridge.card_batches, 1)

    def test_failed_status_does_not_proceed_to_apply(self):
        def failed_status(result):
            if result['action'] == 'status':
                result.update(state='failed', error='corrupt receipt')
        self.bridge.tamper = failed_status
        source = self.directory / 'plan.json'; source.write_text(json.dumps(plan()))
        code, summary = self.run_main(['apply', str(source), '--confirm'])
        self.assertEqual(code, 2)
        self.assertEqual(summary['error'], 'corrupt receipt')
        self.assertEqual(self.bridge.card_batches, 0)

    def test_lock_rejects_concurrent_client_without_sending_request(self):
        client = self.client()
        with client.lock():
            with self.assertRaisesRegex(cli.PlanError, 'Another organization client'):
                with self.client().lock():
                    self.fail('concurrent request entered the fixed-file transport')
        self.assertEqual(self.bridge.invocations, [])

    def test_json_input_is_bounded_and_rejects_ambiguous_values(self):
        for raw in ['{"requestId":"a","requestId":"b"}', '{"value":NaN}', '{"value":Infinity}']:
            source = self.directory / 'input.json'; source.write_text(raw)
            with self.assertRaises(cli.PlanError):
                cli.load(source)
        source.write_bytes(b'123456789')
        with mock.patch.object(cli, 'MAX_BYTES', 8), self.assertRaisesRegex(cli.PlanError, '20 MiB'):
            cli.load(source)

    def test_native_export_failure_is_reported_without_waiting_or_resending(self):
        def failed_export(note, command):
            self.bridge.invocations.append(command)
            (self.directory / 'export-status.json').write_text(json.dumps({
                'schema': 'mnkb.organization-export.v1', 'state': 'failed', 'studySetId': 'STUDY', 'error': 'native inventory failed'}))
            return {'ran': True}
        self.bridge.invoke = failed_export
        with self.assertRaisesRegex(cli.PlanError, 'native inventory failed'):
            self.client().export()
        self.assertEqual(self.bridge.invocations, ['mnkbOrganizationExport'])

    def test_confirmation_and_timeout_validation_precede_any_application_call(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_main(['apply', 'unused.json'])
        with self.assertRaisesRegex(cli.PlanError, 'Timeout'):
            cli.main(['--timeout', 'nan', 'export', '--output', str(self.directory / 'out.json')])
        self.assertEqual(self.bridge.invocations, [])

    def test_persistent_result_polling_timeout_accepts_7200_and_keeps_default_60(self):
        for value in (None, '1800', '3600', '7200'):
            output = self.directory / ('timeout-' + str(value) + '.json')
            arguments = ['--data-dir', str(self.directory)]
            if value is not None: arguments += ['--timeout', value]
            arguments += ['export', '--output', str(output)]
            with mock.patch.object(cli, 'Bridge', return_value=self.bridge), mock.patch.object(cli, 'Client', wraps=cli.Client) as factory, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(cli.main(arguments), 0)
            self.assertEqual(factory.call_args[0][2], 60 if value is None else float(value))
        before = len(self.bridge.invocations)
        with mock.patch.object(cli, 'Bridge') as application:
            for value in ('7200.01', '7201', 'inf', '-inf', 'Infinity', '-Infinity', 'nan', 'NaN', '0', '-1'):
                with self.subTest(timeout=value), self.assertRaisesRegex(cli.PlanError, 'Timeout'):
                    cli.main(['--timeout=' + value, 'export', '--output', str(self.directory / 'rejected.json')])
            application.assert_not_called()
        self.assertEqual(len(self.bridge.invocations), before)
        # Receipt polling and the finite read-only HTTP deadline are separate.
        bridge = object.__new__(cli.Bridge); bridge.base = 'http://127.0.0.1/bridge/v1'; bridge.token = 'offline-placeholder'
        with mock.patch.object(cli.urllib.request, 'urlopen', return_value=io.BytesIO(b'{}')) as transport:
            self.assertEqual(bridge.call('/context'), {})
        self.assertEqual(transport.call_args.kwargs['timeout'], 180)

    def test_busy_context_is_not_misreported_as_an_unopened_study(self):
        with mock.patch.object(self.bridge, 'call', return_value={'available':False,'reason':'app_not_responding'}) as call:
            with self.assertRaisesRegex(cli.PlanError, 'busy or unavailable.*No mutation'):
                self.client()
        self.assertEqual(call.call_count, 1); self.assertEqual(self.bridge.invocations, []); self.assertEqual(list(self.directory.iterdir()), [])

    def test_explicit_invalid_plan_id_is_not_replaced(self):
        changes = self.directory / 'changes.json'
        changes.write_text(json.dumps({'requestId': '', 'operations': plan()['operations']}))
        with mock.patch.object(cli, 'core', side_effect=REAL_CORE), self.assertRaisesRegex(cli.PlanError, 'invalid-id'):
            self.run_main(['prepare', '--changes', str(changes), '--output', str(self.directory / 'out.json')])
        self.assertEqual(self.bridge.actions, [])

    def test_readonly_identity_transport_is_strictly_bound_to_current_database(self):
        with mock.patch.object(cli, 'Client', return_value=self.client()):
            value = cli.verified_database_identity(self.bridge, str(self.directory.resolve().parent.parent))
        self.assertEqual(value['result']['schema'], 'mnkb.organization-identity.v1')
        self.assertEqual(self.bridge.actions, ['identity'])
        self.assertEqual(self.bridge.invocations, ['mnkbOrganizationIdentity'])
        self.assertEqual(self.bridge.card_batches, 0)
        self.bridge.tamper = lambda result: result['result'].update(databaseFolder='/OTHER')
        with mock.patch.object(cli, 'Client', return_value=self.client()), self.assertRaisesRegex(cli.PlanError, 'Live database identity'):
            cli.verified_database_identity(self.bridge, str(self.directory.resolve().parent.parent))

    def test_dynamic_run_token_binds_database_nonce_and_complete_body(self):
        client = self.client(); client.send('preview', plan=plan())
        request = cli.load(self.directory / 'request.json')
        expected = 'mnkbRun' + base64.b32encode(bytes.fromhex(hash_json({'databaseFolder':str(self.directory.resolve().parent.parent),'requestId':request['requestId'],'requestHash':hash_json(request)}))).decode().rstrip('=')
        self.assertEqual(self.bridge.invocations, [expected]); self.assertEqual(len(expected), 59)
        self.assertRegex(expected, r'^[A-Za-z0-9_]{1,64}$')
        self.assertEqual(base64.b32decode(expected[7:]+'===='), bytes.fromhex(hash_json({'databaseFolder':str(self.directory.resolve().parent.parent),'requestId':request['requestId'],'requestHash':hash_json(request)})))
        self.assertNotEqual(expected, 'mnkbOrganizationRun')
        for patch in ({'databaseFolder':'/B'}, {'requestId':'another'}, {'requestHash':'0'*64}):
            binding={'databaseFolder':str(self.directory.resolve().parent.parent),'requestId':request['requestId'],'requestHash':hash_json(request)}; binding.update(patch)
            self.assertNotEqual(expected, 'mnkbRun' + base64.b32encode(bytes.fromhex(hash_json(binding))).decode().rstrip('='))

    def test_wrong_database_offer_is_known_zero_post_without_polling_or_fallback(self):
        original = self.bridge.call; calls=[]
        def call(route, body=None):
            calls.append((route,body))
            if route == '/notes/CARD/addon-commands':
                return {'commands':[{'addon':cli.ADDON,'commandId':'mnkbRun' + 'A'*52}]}
            if route.endswith('/addon-command'): raise AssertionError('wrong binding must never POST')
            return original(route,body)
        self.bridge.call=call; self.bridge.invoke=lambda note,command,progress=None: cli.Bridge.invoke(self.bridge,note,command,progress=progress)
        client=self.client()
        with mock.patch.object(cli.time,'sleep') as sleep, self.assertRaises(cli.CommandNotOfferedError):
            client.send('status',receipt_id='PLAN')
        self.assertFalse(sleep.called); self.assertFalse(any(route.endswith('/addon-command') for route,_ in calls))
        self.assertFalse((self.directory/'results').exists())

    def test_readonly_offer_timeout_is_durably_zero_post_and_never_polled(self):
        calls=[]
        def call(route, body=None):
            calls.append((route,body))
            if route == '/context': return {'studySet':{'topicid':'STUDY'},'selectedNotes':[{'noteid':'CARD'}]}
            raise TimeoutError('read-only offer deadline')
        self.bridge.call=call
        self.bridge.invoke=lambda note,command,progress=None: cli.Bridge.invoke(self.bridge,note,command,progress=progress)
        with mock.patch.object(cli.time,'sleep') as sleep, self.assertRaises(cli.CommandNotDispatchedError):
            self.client().send('status',receipt_id='PLAN')
        self.assertFalse(sleep.called)
        self.assertFalse(any(body is not None for _,body in calls))
        request=cli.load(self.directory/'request.json')
        trace=cli.load(self.directory/'client-transports'/(request['requestId']+'.json'))
        self.assertEqual(trace['phase'],'offer-failed'); self.assertIs(trace['commandPostAttempted'],False)
        self.assertEqual(trace['requestHash'],hash_json(request)); self.assertEqual(trace['action'],'status')
        self.assertEqual([row['phase'] for row in trace['events']],['request-written','offer-started','offer-failed'])

    def test_post_timeout_has_durable_attempt_evidence_and_never_resends(self):
        calls=[]
        original=self.bridge.call
        def call(route, body=None):
            calls.append((route,body))
            request=cli.load(self.directory/'request.json') if (self.directory/'request.json').exists() else None
            if route.endswith('/addon-commands'):
                command=cli.bound_run_command(str(self.directory.resolve().parent.parent),request['requestId'],hash_json(request))
                return {'commands':[{'addon':cli.ADDON,'commandId':command}]}
            if route.endswith('/addon-command'):
                trace=cli.load(self.directory/'client-transports'/(request['requestId']+'.json'))
                self.assertEqual(trace['phase'],'post-started'); self.assertIs(trace['commandPostAttempted'],True)
                raise TimeoutError('POST outcome unknown')
            return original(route,body)
        self.bridge.call=call
        self.bridge.invoke=lambda note,command,progress=None: cli.Bridge.invoke(self.bridge,note,command,progress=progress)
        with self.assertRaisesRegex(cli.PlanError,'Completion unknown'):
            self.client().send('status',receipt_id='PLAN')
        self.assertEqual(sum(body is not None for _,body in calls),1)
        request=cli.load(self.directory/'request.json');trace=cli.load(self.directory/'client-transports'/(request['requestId']+'.json'))
        self.assertIs(trace['commandPostAttempted'],True); self.assertEqual(trace['phase'],'completion-unknown')
        self.assertEqual([row['phase'] for row in trace['events']],['request-written','offer-started','offer-returned','post-started','post-unknown','completion-unknown'])

    def test_post_timeout_reconciles_one_original_result_with_trace(self):
        original_call=self.bridge.call; original_invoke=self.bridge.invoke; posts=[]
        def call(route, body=None):
            if route.endswith('/addon-commands'):
                request=cli.load(self.directory/'request.json')
                return {'commands':[{'addon':cli.ADDON,'commandId':cli.bound_run_command(str(self.directory.resolve().parent.parent),request['requestId'],hash_json(request))}]}
            if route.endswith('/addon-command'):
                posts.append(body);original_invoke('CARD',body['commandId']);raise TimeoutError('lost original response')
            return original_call(route,body)
        self.bridge.call=call
        self.bridge.invoke=lambda note,command,progress=None: cli.Bridge.invoke(self.bridge,note,command,progress=progress)
        result=self.client().send('preview',plan=plan())
        self.assertEqual(result['state'],'complete');self.assertEqual(len(posts),1)
        self.assertIs(result['transportReconciliation']['resent'],False)
        trace=cli.load(self.directory/'client-transports'/(result['requestId']+'.json'))
        self.assertEqual(trace['phase'],'result-confirmed');self.assertIs(trace['commandPostAttempted'],True)
        self.assertEqual(trace['requestHash'],result['requestHash'])

    def test_http_read_deadline_is_longer_but_post_deadline_stays_25(self):
        bridge=cli.Bridge.__new__(cli.Bridge);bridge.base='http://127.0.0.1:1';bridge.token='not-a-real-token'
        response=mock.MagicMock();response.__enter__.return_value.read.return_value=b'{}'
        with mock.patch.object(cli.urllib.request,'urlopen',return_value=response) as urlopen:
            bridge.call('/context');bridge.call('/notes/CARD/addon-command',{'confirm':True})
        self.assertEqual([row.kwargs['timeout']for row in urlopen.call_args_list],[180,25])

    def test_confirmed_result_trace_failure_is_not_polled_as_unknown(self):
        original=cli.durable_transport_trace
        def fail_confirmation(path,value,**kwargs):
            if value['phase']=='result-confirmed': raise OSError('trace storage failed')
            return original(path,value,**kwargs)
        with mock.patch.object(cli,'durable_transport_trace',side_effect=fail_confirmation), mock.patch.object(cli.time,'sleep') as sleep:
            with self.assertRaisesRegex(cli.PlanError,'original native result is confirmed complete.*transport evidence'):
                self.client().send('preview',plan=plan())
        self.assertFalse(sleep.called)
        request=cli.load(self.directory/'request.json');result=cli.load(self.directory/'results'/(request['requestId']+'.json'))
        self.assertEqual(result['state'],'complete');self.assertEqual(result['requestHash'],hash_json(request))
        self.assertEqual(self.bridge.actions,['preview'])

    def test_client_trace_nonce_collision_preserves_existing_evidence_before_invoke(self):
        nonce='a'*32;path=self.directory/'client-transports'/('cli-'+nonce+'.json');path.parent.mkdir()
        original=b'{"original":"preserve"}\n';path.write_bytes(original)
        with mock.patch.object(cli.uuid,'uuid4',return_value=type('Nonce',(),{'hex':nonce})()):
            with self.assertRaises(FileExistsError):self.client().send('preview',plan=plan())
        self.assertEqual(path.read_bytes(),original);self.assertEqual(self.bridge.invocations,[])

    def test_post_marker_persistence_failure_prevents_post(self):
        original_call=self.bridge.call;original_trace=cli.durable_transport_trace;posts=[]
        def call(route,body=None):
            if route.endswith('/addon-commands'):
                request=cli.load(self.directory/'request.json')
                return {'commands':[{'addon':cli.ADDON,'commandId':cli.bound_run_command(str(self.directory.resolve().parent.parent),request['requestId'],hash_json(request))}]}
            if body is not None:posts.append(body);raise AssertionError('marker failed before POST')
            return original_call(route,body)
        def fail_marker(path,value,**kwargs):
            if value['phase']=='post-started':raise OSError('marker fsync failed')
            return original_trace(path,value,**kwargs)
        self.bridge.call=call;self.bridge.invoke=lambda note,command,progress=None:cli.Bridge.invoke(self.bridge,note,command,progress=progress)
        with mock.patch.object(cli,'durable_transport_trace',side_effect=fail_marker), mock.patch.object(cli.time,'sleep') as sleep:
            with self.assertRaises(OSError):self.client().send('status',receipt_id='PLAN')
        self.assertFalse(posts);self.assertFalse(sleep.called)
        request=cli.load(self.directory/'request.json');trace=cli.load(self.directory/'client-transports'/(request['requestId']+'.json'))
        self.assertEqual(trace['phase'],'offer-returned');self.assertIs(trace['commandPostAttempted'],False)

    def test_node_core_validates_actual_plan_schema(self):
        self.assertEqual(len(REAL_CORE(plan(), 'plan')), 64)
        wrong = plan(); wrong['operations'][0]['op'] = 'delete'
        with self.assertRaisesRegex(cli.PlanError, 'unsupported-operation'):
            REAL_CORE(wrong, 'plan')


    def test_legacy_plans_are_readable_but_never_submitted(self):
        old = plan(); old['before']['schema'] = 'mnkb.organization-snapshot.v1'
        c = self.client(); before_files = list(self.directory.iterdir())
        for action in ('preview', 'apply', 'createPreview', 'createApply'):
            with self.assertRaisesRegex(cli.PlanError, 'snapshot-v1-read-only'):
                c.send(action, plan=old)
        self.assertEqual(self.bridge.invocations, []); self.assertEqual(list(self.directory.iterdir()), before_files)
        with mock.patch.object(cli, 'core', side_effect=REAL_CORE):
            historical = cli.plan_projection(old['before'], old['operations'], writable=False)
            self.assertNotIn('schema', historical)
            with self.assertRaisesRegex(cli.PlanError, 'snapshot-v1-read-only'):
                cli.plan_projection(old['before'], [])
            modern = cli.plan_projection(snapshot(), [])
            self.assertEqual(modern['schema'], 'mnkb.organization-snapshot.v2')
        self.assertNotIn('schema', cli.workflow_projection(old['before']))

    def test_v2_root_canonical_order_and_children_remain_strict(self):
        current = snapshot(); current['nodes'].append({'id':'AAA', 'parentId':None,'children':[],'title':'root','contentDigest':'3'*64}); current['archive']['AAA']={}; current['roots']=['ROOT','AAA']
        with mock.patch.object(cli, 'core', side_effect=REAL_CORE):
            with self.assertRaisesRegex(cli.PlanError, 'roots-not-canonical'): cli.require_writable_snapshot(current)
            current['roots'].sort(); cli.require_writable_snapshot(current)
            expected = cli.plan_projection(current, []); self.assertEqual(expected['roots'], ['AAA', 'ROOT'])
            legacy = json.loads(json.dumps(current)); legacy['schema']='mnkb.organization-snapshot.v1'; legacy['roots'].reverse()
            historical = cli.plan_projection(legacy, [], writable=False); self.assertEqual(historical['roots'], ['ROOT','AAA']); self.assertNotIn('schema', historical)


def create_profile():
    return {'schema': 'mnkb.create-profile.v1', 'syncRelations': False, 'indexSources': [],
            'types': {'plain': {'colorIndex': 12, 'fields': []}}}


def create_spec():
    return {'schema': 'mnkb.create-spec.v1', 'requestId': 'CREATEPLAN', 'profile': create_profile(),
            'nodes': [{'alias': 'NEW', 'type': 'plain', 'title': '新测试节点', 'parent': {'noteId': 'ROOT'}, 'contentState': 'empty'}]}



class CreationBridge(FakeBridge):
    def __init__(self, directory):
        super().__init__(directory)
        self.current = snapshot()
        self.creations = {}
        self.creation_batches = 0
        self.lost_creation_reply = False
        self.drop_creation_receipt = False
        self.index_failure = False

    def invoke(self, note, command, progress=None):
        if command == 'mnkbOrganizationExport':
            self.invocations.append(command)
            self.write_snapshot(self.current)
            return {'ran': True}
        request = cli.load(self.directory / 'request.json')
        if not request['action'].startswith('create'):
            return super().invoke(note, command)
        self.invocations.append(command); self.actions.append(request['action'])
        action = request['action']
        if action == 'createStatus':
            payload = self.creations.get(request['receiptId'])
        elif action == 'createPreview':
            payload = {'schema': 'mnkb.create-preview.v1', 'requestId': request['plan']['requestId'], 'studySetId': 'STUDY', 'planHash': hash_json(request['plan'])}
        elif action == 'createRetryIndex':
            payload = self.creations[request['receiptId']]
            payload['index'] = {'status': 'complete'}
        elif action == 'createApply':
            plan = request['plan']
            backup = self.directory / 'creations' / (plan['requestId'] + '.before.json'); backup.parent.mkdir(exist_ok=True); backup.write_text(json.dumps(plan['before']))
            if plan['requestId'] not in self.creations:
                self.creation_batches += 1
                aliases = {node['alias']: 'CREATED-' + str(self.creation_batches) + '-' + str(index) for index, node in enumerate(plan['nodes'])}
                known = {node['id']: node for node in self.current['nodes']}
                for proposed in plan['nodes']:
                    parent = proposed['parent']; parent_id = None if parent is None else parent.get('noteId') or aliases[parent['alias']]
                    native = {'id': aliases[proposed['alias']], 'parentId': parent_id, 'children': [], 'title': proposed['title'], 'contentDigest': hash_json(proposed)}
                    self.current['nodes'].append(native); known[native['id']] = native; self.current['archive'][native['id']] = {}
                    if parent_id: known[parent_id]['children'].append(native['id'])
                    else: self.current['roots'].append(native['id'])
                self.current['revision'] = hash_json(self.current)
                self.last_creation_receipt = {'schema': 'mnkb.create-receipt.v1', 'requestId': plan['requestId'], 'studySetId': 'STUDY',
                    'planHash': hash_json(plan), 'status': 'complete', 'aliases': aliases, 'afterRevision': self.current['revision'],
                    'operationCount': len(plan['nodes']), 'profile': plan['profile'],
                    'completed': [{'index': index, 'alias': node['alias'], 'id': aliases[node['alias']], 'title': node['title'], 'type': node['type'],
                        'parentId': None if node['parent'] is None else node['parent'].get('noteId') or aliases[node['parent']['alias']]} for index, node in enumerate(plan['nodes'])],
                    'index': {'status': 'failed' if self.index_failure else 'complete'}}
                if not self.drop_creation_receipt: self.creations[plan['requestId']] = self.last_creation_receipt
            payload = self.creations.get(plan['requestId']) or self.last_creation_receipt
        else:
            raise AssertionError(action)
        result = {'schema': 'mnkb.organization-result.v1', 'requestId': request['requestId'], 'requestHash': hash_json(request),
                  'action': action, 'state': 'complete', 'result': payload}
        output = self.directory / 'results' / (request['requestId'] + '.json'); output.parent.mkdir(exist_ok=True)
        if not (action == 'createApply' and self.lost_creation_reply): output.write_text(json.dumps(result))
        if action == 'createApply' and self.lost_creation_reply: raise TimeoutError('reply lost')
        return {'ran': True}


class CreationClientTests(unittest.TestCase):
    tearDown = OrganizationClientTests.tearDown
    def run_main(self, arguments):
        with mock.patch.object(cli, 'Bridge', return_value=self.bridge), contextlib.redirect_stdout(io.StringIO()) as output:
            code = cli.main(['--data-dir', str(self.directory), '--timeout', '.01'] + arguments)
        return code, json.loads(output.getvalue())

    def setUp(self):
        OrganizationClientTests.setUp(self)
        self.bridge = CreationBridge(self.directory)

    def test_creation_prepare_apply_alias_persistence_and_replay(self):
        spec = self.directory / 'spec.json'; spec.write_text(json.dumps(create_spec()))
        plan_path, aliases = self.directory / 'create.json', self.directory / 'aliases.json'
        self.assertEqual(self.run_main(['create-prepare', '--spec', str(spec), '--output', str(plan_path)])[0], 0)
        for number in range(2):
            output = self.directory / ('created-' + str(number) + '.json')
            self.assertEqual(self.run_main(['create-apply', str(plan_path), '--confirm', '--output', str(output), '--aliases', str(aliases)])[0], 0)
        self.assertEqual(self.bridge.creation_batches, 1)
        self.assertEqual(self.bridge.snapshot_creations, 1)
        self.assertEqual(set(cli.load(aliases)['aliases']), {'NEW'})
        self.assertEqual(self.bridge.actions.count('createApply'), 1)

    def test_unknown_creation_only_queries_status_on_later_attempts(self):
        plan_path = self.directory / 'create.json'; plan_path.write_text(json.dumps(cli.make_create_plan(create_spec(), snapshot())))
        self.bridge.lost_creation_reply = True; self.bridge.drop_creation_receipt = True
        for number in range(2):
            code, result = self.run_main(['create-apply', str(plan_path), '--confirm', '--output', str(self.directory / ('unknown-' + str(number) + '.json')), '--aliases', str(self.directory / 'aliases.json')])
            self.assertEqual(code, 2); self.assertEqual(result['state'], 'unknown')
        self.assertEqual(self.bridge.creation_batches, 1)
        self.assertEqual(self.bridge.actions.count('createApply'), 1)
        self.assertFalse((self.directory / 'aliases.json').exists())

    def test_lost_reply_can_be_reconciled_from_native_receipt_without_new_creation(self):
        plan_path = self.directory / 'create.json'; plan_path.write_text(json.dumps(cli.make_create_plan(create_spec(), snapshot())))
        self.bridge.lost_creation_reply = True
        self.assertEqual(self.run_main(['create-apply', str(plan_path), '--confirm', '--output', str(self.directory / 'unknown.json'), '--aliases', str(self.directory / 'aliases.json')])[0], 2)
        self.assertEqual(self.run_main(['create-apply', str(plan_path), '--confirm', '--output', str(self.directory / 'confirmed.json'), '--aliases', str(self.directory / 'aliases.json')])[0], 0)
        self.assertEqual(self.bridge.creation_batches, 1)
        self.assertTrue((self.directory / 'aliases.json').exists())

    def test_creation_profile_and_alias_validation(self):
        for mutate in [lambda s: s['profile'].pop('syncRelations'), lambda s: s['profile'].pop('indexSources'),
                       lambda s: s['profile'].update(indexSources=['other']), lambda s: s['nodes'].append(dict(s['nodes'][0])),
                       lambda s: s['nodes'][0].update(contentState='invented-body'), lambda s: s['nodes'][0].update(parent={'alias': 'MISSING'}),
                       lambda s: s['nodes'][0].update(parent={'noteId': 'MISSING'}), lambda s: s['nodes'][0].update(type=['invalid'])]:
            with self.subTest(mutate=mutate):
                spec = create_spec(); mutate(spec)
                with self.assertRaises(cli.PlanError): cli.make_create_plan(spec, snapshot())
        spec = create_spec(); spec['nodes'].insert(0, {'alias': 'CHILD', 'type': 'plain', 'title': 'child', 'parent': {'alias': 'NEW'}, 'contentState': 'empty'})
        self.assertEqual([node['alias'] for node in cli.make_create_plan(spec, snapshot())['nodes']], ['NEW', 'CHILD'])

    def test_optional_native_carrier_requires_exact_explicit_metadata(self):
        profile = create_profile(); profile['nativeCarrier'] = {'docMd5': 'a' * 32, 'startPage': 0, 'endPage': 0}
        self.assertEqual(cli.validate_create_profile(profile), profile)
        for mutate in [lambda value: value.update(startPage=1), lambda value: value.update(endPage=True), lambda value: value.update(docMd5='../doc'), lambda value: value.update(other='ignored')]:
            altered = json.loads(json.dumps(profile)); mutate(altered['nativeCarrier'])
            with self.assertRaises(cli.PlanError): cli.validate_create_profile(altered)

    def test_creation_index_retry_never_recreates_cards(self):
        self.bridge.index_failure = True
        plan_path = self.directory / 'create.json'; plan_path.write_text(json.dumps(cli.make_create_plan(create_spec(), snapshot())))
        self.assertEqual(self.run_main(['create-apply', str(plan_path), '--confirm', '--output', str(self.directory / 'created.json'), '--aliases', str(self.directory / 'aliases.json')])[0], 2)
        self.assertEqual(self.run_main(['create-retry-index', 'CREATEPLAN', '--confirm'])[0], 0)
        self.assertEqual(self.bridge.creation_batches, 1)
        self.assertEqual(self.bridge.actions.count('createApply'), 1)



class WorkflowBridge(CreationBridge):
    def invoke(self, note, command, progress=None):
        if command == 'mnkbOrganizationExport': return super().invoke(note, command)
        request = cli.load(self.directory / 'request.json')
        if request['action'].startswith('create'): return super().invoke(note, command)
        self.invocations.append(command); self.actions.append(request['action'])
        action = request['action']
        if action == 'indexCapture':
            backup = self.directory / 'index-recovery' / (request['receiptId'] + '.before.json'); backup.parent.mkdir(exist_ok=True); backup.write_text(json.dumps(self.current))
            payload = {'schema': 'mnkb.index-capture.v1', 'requestId': request['receiptId'], 'bindingHash': request['bindingHash'], 'studySetId': 'STUDY', 'status': 'complete',
                'storageDirectory': str(self.directory), 'databaseFolder': str(self.directory.parent.parent), 'beforeRevision': self.current['revision'], 'captureHash': 'd' * 64}
        elif action == 'indexReconcile':
            payload = {'schema': 'mnkb.index-recovery-receipt.v1', 'requestId': request['receiptId'], 'bindingHash': request['bindingHash'], 'studySetId': 'STUDY',
                'status': 'complete', 'captureHash': 'd' * 64, 'creationReceiptIds': request['creationReceiptIds']}
        elif action == 'status': payload = self.receipts.get(request['receiptId'])
        elif action == 'preview': payload = {'schema': 'mnkb.organization-preview.v1', 'requestId': request['plan']['requestId'], 'studySetId': 'STUDY', 'planHash': hash_json(request['plan'])}
        elif action == 'apply':
            plan = request['plan']
            if plan['requestId'] not in self.receipts:
                self.card_batches += 1; known = {node['id']: node for node in self.current['nodes']}
                for operation in plan['operations']:
                    source = known[operation['noteId']]
                    if operation['op'] == 'rename': source['title'] = operation['title']
                    else:
                        if source['parentId']: known[source['parentId']]['children'].remove(source['id'])
                        else: self.current['roots'].remove(source['id'])
                        source['parentId'] = operation['targetParentId']; known[source['parentId']]['children'].append(source['id'])
                self.current['revision'] = hash_json(self.current)
                self.receipts[plan['requestId']] = {'schema': 'mnkb.organization-receipt.v1', 'requestId': plan['requestId'], 'studySetId': 'STUDY',
                    'planHash': hash_json(plan), 'status': 'complete', 'afterRevision': self.current['revision'], 'index': {'status': 'complete'}}
            payload = self.receipts[plan['requestId']]
        else: raise AssertionError(action)
        result = {'schema': 'mnkb.organization-result.v1', 'requestId': request['requestId'], 'requestHash': hash_json(request), 'action': action, 'state': 'complete', 'result': payload}
        output = self.directory / 'results' / (request['requestId'] + '.json'); output.parent.mkdir(exist_ok=True); output.write_text(json.dumps(result))
        return {'ran': True}


def workflow_scope(planning, profile, aliases, sources=None, mapping=None):
    return {'schema': 'mnkb.organization-workflow-scope.v1', 'workflowId': 'TEST-WORKFLOW', 'studySetId': 'STUDY',
            'mode': 'isolated-projection', 'planningHash': hash_json(planning), 'profileHash': hash_json(profile),
            'approvedSourceIds': sources or [], 'approvedAliases': aliases, 'mapping': mapping or {}}


class WorkflowClientTests(unittest.TestCase):
    tearDown = OrganizationClientTests.tearDown
    def setUp(self):
        OrganizationClientTests.setUp(self); self.bridge = WorkflowBridge(self.directory)

    def test_creation_only_workflow_batches_dependencies_and_replays(self):
        spec = create_spec(); spec['nodes'] = [{'alias': 'N' + str(index), 'type': 'plain', 'title': 'node ' + str(index),
            'parent': {'noteId': 'ROOT'} if index == 0 else {'alias': 'N' + str(index - 1)}, 'contentState': 'empty'} for index in range(201)]
        scope = workflow_scope(spec, spec['profile'], [node['alias'] for node in spec['nodes']])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        preview = cli.workflow_dry_run(workflow, snapshot())
        self.assertEqual(preview['createdAliases'], 201); self.assertEqual(preview['creationBatches'], 2)
        client = cli.Client(self.bridge, self.directory, .01)
        state_path = self.directory / 'state.json'
        result = cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(result['phase'], 'complete'); self.assertEqual(result['createdCount'], 201)
        self.assertEqual(self.bridge.creation_batches, 2); self.assertEqual(self.bridge.snapshot_creations, 1)
        self.assertEqual(len(cli.load(result['aliasFile'])['aliases']), 201)
        replay = cli.run_workflow(client, workflow, state_path, True)
        self.assertTrue(replay['replayed']); self.assertEqual(self.bridge.creation_batches, 2)

    def test_cold_resume_accepts_cross_batch_forest_reordering_without_recreating(self):
        spec = create_spec()
        def node(alias, parent):
            return {'alias': alias, 'type': 'plain', 'title': alias, 'parent': parent, 'contentState': 'empty'}
        spec['nodes'] = [node('T' + str(i), {'noteId': 'ROOT'}) for i in range(3)]
        spec['nodes'] += [node('C' + str(i), {'alias': 'T' + str(i % 3)}) for i in range(200)]
        # The second batch begins with C197..C199. G_INTERNAL initially waits for
        # C199, while G_EXTERNAL can run immediately after its C0 parent resolves.
        spec['nodes'] += [node('G_INTERNAL', {'alias': 'C199'}), node('G_EXTERNAL', {'alias': 'C0'}),
                          node('H_INTERNAL', {'alias': 'G_INTERNAL'}), node('H_EXTERNAL', {'alias': 'G_EXTERNAL'})]
        scope = workflow_scope(spec, spec['profile'], [n['alias'] for n in spec['nodes']])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        state_path = self.directory / 'state.json'; client = cli.Client(self.bridge, self.directory, .01)
        original = cli.workflow_reconcile
        def lose_process_before_reconciling_second_batch(*args, **kwargs):
            if args[2]['active']['start'] == 200:
                raise OSError('simulated cold restart after native batch completion')
            return original(*args, **kwargs)
        with mock.patch.object(cli, 'workflow_reconcile', side_effect=lose_process_before_reconciling_second_batch), self.assertRaisesRegex(OSError, 'cold restart'):
            cli.run_workflow(client, workflow, state_path, True)
        saved = cli.load(state_path)
        self.assertEqual(saved['createdCount'], 200); self.assertEqual(saved['active']['start'], 200)
        files = state_path.with_name(state_path.name + '.files')
        native_plan = cli.load(files / saved['active']['planFile'])
        global_alias_order = [n['alias'] for n in workflow['createNodes'][200:]]
        native_alias_order = [n['alias'] for n in native_plan['nodes']]
        self.assertNotEqual(native_alias_order, global_alias_order)
        self.assertEqual(set(native_alias_order), set(global_alias_order))
        self.assertLess(native_alias_order.index('G_EXTERNAL'), native_alias_order.index('G_INTERNAL'))
        self.assertEqual(self.bridge.creation_batches, 2)
        cold_client = cli.Client(self.bridge, self.directory, .01)
        readonly = cli.run_workflow(cold_client, workflow, state_path, False)
        self.assertEqual(readonly['createdCount'], len(spec['nodes']))
        complete = cli.run_workflow(cold_client, workflow, state_path, True)
        self.assertEqual(complete['phase'], 'complete')
        self.assertEqual(self.bridge.creation_batches, 2)
        self.assertEqual(self.bridge.actions.count('createApply'), 2)
        cli.workflow_validate_state(workflow, cli.load(state_path), cold_client, files)

    def test_prepared_stage_resume_clears_missing_receipt_warning_before_dispatch(self):
        spec = create_spec(); scope = workflow_scope(spec, spec['profile'], ['NEW'])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        state_path = self.directory / 'state.json'; client = cli.Client(self.bridge, self.directory, .01)
        with mock.patch.object(cli, 'workflow_submit_active', side_effect=OSError('stop before first dispatch')), self.assertRaisesRegex(OSError, 'before first dispatch'):
            cli.run_workflow(client, workflow, state_path, True)
        saved = cli.load(state_path)
        self.assertEqual(saved['phase'], 'prepared'); self.assertFalse(saved['active']['dispatched'])
        original = client.send; inspected = []
        def inspect_dispatch(action, *args, **kwargs):
            if action == 'createApply':
                persisted = cli.load(state_path); self.assertNotIn('error', persisted); inspected.append(action)
            return original(action, *args, **kwargs)
        with mock.patch.object(client, 'send', side_effect=inspect_dispatch):
            result = cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(result['phase'], 'complete'); self.assertEqual(inspected, ['createApply'])
        self.assertEqual(self.bridge.creation_batches, 1)

    def test_multibatch_reuses_only_receipt_verified_native_after_export(self):
        spec = create_spec(); spec['nodes'] = [dict(spec['nodes'][0], alias='N' + str(i)) for i in range(201)]
        scope = workflow_scope(spec, spec['profile'], [n['alias'] for n in spec['nodes']])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        client = cli.Client(self.bridge, self.directory, .01); state_path = self.directory / 'state.json'
        result = cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(result['phase'], 'complete')
        self.assertEqual(self.bridge.creation_batches, 2)
        self.assertEqual(self.bridge.invocations.count('mnkbOrganizationExport'), 4,
            'initial baseline, first planning baseline, and one real after-export for each of two batches')
        self.assertEqual(result['finalRevision'], self.bridge.current['revision'])
        files = state_path.with_name(state_path.name + '.files')
        for stage in result['stages']:
            after = cli.load(files / (stage['requestId'] + '.after.json'))
            self.assertEqual(hash_json(after), stage['afterSnapshotHash'])
            self.assertEqual(after['revision'], self.bridge.creations[stage['requestId']]['afterRevision'])
        replay = cli.run_workflow(cli.Client(self.bridge, self.directory, .01), workflow, state_path, True)
        self.assertTrue(replay['replayed']); self.assertEqual(self.bridge.invocations.count('mnkbOrganizationExport'), 5)

    def test_host_strict_preflight_rejects_external_edits_without_redundant_cli_export(self):
        for kind in ('create', 'change'):
            with self.subTest(kind=kind):
                directory = self.directory / kind; directory.mkdir(); bridge = WorkflowBridge(directory)
                client = cli.Client(bridge, directory, .01)
                if kind == 'create':
                    planning = create_spec(); profile = planning['profile']
                    scope = workflow_scope(planning, profile, ['NEW'])
                    workflow = cli.prepare_workflow(planning, scope, profile, snapshot(), True)
                else:
                    planning = {'schemaVersion': 'mnkb.reorg-plan.v3', 'mainCardActions': [{'id': 'BUSINESS', 'oldTitle': '', 'newTitle': 'reviewed title',
                        'oldParentId': 'BUSINESS-ROOT', 'newParentId': 'BUSINESS-ROOT', 'actionKind': 'rename_only', 'reviewStatus': 'candidate-native-preflight'}],
                        'legacyCardTriageActions': [], 'newNodesToCreate': []}
                    profile = create_profile(); scope = workflow_scope(planning, profile, [], ['BUSINESS'], {'BUSINESS': 'CARD', 'BUSINESS-ROOT': 'ROOT'})
                    workflow = cli.prepare_workflow(planning, scope, profile, snapshot())
                original_submit, original_invoke = cli.workflow_submit_active, bridge.invoke
                def external_edit_before_submit(*args, **kwargs):
                    bridge.current['nodes'][1]['title'] = 'external edit before submit'
                    bridge.current['revision'] = hash_json(bridge.current)
                    return original_submit(*args, **kwargs)
                def strict_native_guard(note, command, progress=None):
                    if command.startswith('mnkbRun'):
                        request = cli.load(directory / 'request.json')
                        if request['action'] in ('preview', 'createPreview') and request['plan']['before']['revision'] != bridge.current['revision']:
                            bridge.invocations.append(command); bridge.actions.append(request['action'])
                            result = {'schema': 'mnkb.organization-result.v1', 'requestId': request['requestId'], 'requestHash': hash_json(request),
                                'action': request['action'], 'state': 'failed', 'error': 'native-stale-plan', 'result': None}
                            output = directory / 'results' / (request['requestId'] + '.json'); output.parent.mkdir(exist_ok=True); output.write_text(json.dumps(result))
                            return {'ran': True}
                    return original_invoke(note, command)
                with mock.patch.object(cli, 'workflow_submit_active', side_effect=external_edit_before_submit), mock.patch.object(bridge, 'invoke', side_effect=strict_native_guard):
                    result = cli.run_workflow(client, workflow, directory / 'state.json', True)
                self.assertNotEqual(result['phase'], 'complete')
                self.assertEqual(bridge.creation_batches, 0); self.assertEqual(bridge.card_batches, 0)
                self.assertNotIn('createApply', bridge.actions); self.assertNotIn('apply', bridge.actions)
                self.assertEqual(bridge.invocations.count('mnkbOrganizationExport'), 2)
                self.assertEqual(bridge.current['nodes'][1]['title'], 'external edit before submit')

    def test_reorganization_workflow_creates_then_moves_and_renames(self):
        planning = {'schemaVersion': 'mnkb.reorg-plan.v3', 'mainCardActions': [{'id': 'BUSINESS', 'oldTitle': '', 'newTitle': '测度空间',
            'oldParentId': 'BUSINESS-ROOT', 'newParentId': 'NEW', 'actionKind': 'rename_and_reparent', 'reviewStatus': 'candidate-native-preflight'}],
            'legacyCardTriageActions': [], 'newNodesToCreate': [{'id': 'NEW', 'type': 'plain', 'title': 'new parent', 'parentId': 'BUSINESS-ROOT'}]}
        profile = create_profile(); scope = workflow_scope(planning, profile, ['NEW'], ['BUSINESS'], {'BUSINESS': 'CARD', 'BUSINESS-ROOT': 'ROOT'})
        workflow = cli.prepare_workflow(planning, scope, profile, snapshot())
        preview = cli.workflow_dry_run(workflow, snapshot()); self.assertEqual(preview['operations'], 2)
        state_path = self.directory / 'state.json'; client = cli.Client(self.bridge, self.directory, .01)
        result = cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(result['phase'], 'complete'); self.assertEqual(result['operationCount'], 2)
        card = next(node for node in self.bridge.current['nodes'] if node['id'] == 'CARD')
        self.assertEqual(card['title'], '测度空间'); self.assertEqual(card['parentId'], result['aliases']['NEW'])
        self.assertEqual(self.bridge.card_batches, 1)
        self.assertEqual(cli.run_workflow(client, workflow, state_path, False)['phase'], 'complete')

    def test_workflow_unknown_creation_never_recreates_and_status_is_read_only(self):
        spec = create_spec(); scope = workflow_scope(spec, spec['profile'], ['NEW'])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        self.bridge.lost_creation_reply = True; self.bridge.drop_creation_receipt = True
        state_path = self.directory / 'state.json'; client = cli.Client(self.bridge, self.directory, .01)
        for write in (True, False, True):
            result = cli.run_workflow(client, workflow, state_path, write)
            self.assertEqual(result['phase'], 'unknown')
        self.assertEqual(self.bridge.creation_batches, 1)
        self.assertEqual(self.bridge.actions.count('createApply'), 1)

    def test_workflow_reconciles_lost_creation_reply_from_receipt(self):
        spec = create_spec(); scope = workflow_scope(spec, spec['profile'], ['NEW'])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        self.bridge.lost_creation_reply = True
        result = cli.run_workflow(cli.Client(self.bridge, self.directory, .01), workflow, self.directory / 'state.json', True)
        self.assertEqual(result['phase'], 'complete'); self.assertEqual(self.bridge.creation_batches, 1)

    def test_deferred_rows_never_use_proposed_parent_or_change_title(self):
        planning = {'schemaVersion': 'mnkb.reorg-plan.v3', 'mainCardActions': [{'id': 'BUSINESS', 'oldTitle': '', 'newTitle': '',
            'oldParentId': 'BUSINESS-ROOT', 'newParentId': 'BUSINESS-ROOT', 'proposedParentId': 'MISSING', 'actionKind': 'keep_as_is', 'reviewStatus': 'deferred-indexed-subtree-review'}],
            'legacyCardTriageActions': [], 'newNodesToCreate': []}
        profile = create_profile(); scope = workflow_scope(planning, profile, [], ['BUSINESS'], {'BUSINESS': 'CARD', 'BUSINESS-ROOT': 'ROOT'})
        workflow = cli.prepare_workflow(planning, scope, profile, snapshot())
        self.assertEqual(cli.workflow_dry_run(workflow, snapshot())['operations'], 0)
        self.assertEqual(self.bridge.card_batches, 0)

    def test_completed_alias_cannot_be_replaced_before_a_later_creation_stage(self):
        spec = create_spec(); spec['nodes'] = [{'alias': 'N' + str(index), 'type': 'plain', 'title': 'node ' + str(index),
            'parent': {'noteId': 'ROOT'} if index == 0 else {'alias': 'N0'}, 'contentState': 'empty'} for index in range(201)]
        scope = workflow_scope(spec, spec['profile'], [node['alias'] for node in spec['nodes']])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        state_path = self.directory / 'state.json'; client = cli.Client(self.bridge, self.directory, .01)
        original = cli.workflow_reconcile
        def stop_after_first(*args, **kwargs):
            result = original(*args, **kwargs)
            if args[2]['createdCount'] == 200: raise cli.PlanError('test interruption after confirmed first stage')
            return result
        with mock.patch.object(cli, 'workflow_reconcile', side_effect=stop_after_first), self.assertRaisesRegex(cli.PlanError, 'test interruption'):
            cli.run_workflow(client, workflow, state_path, True)
        saved = cli.load(state_path); self.assertEqual(saved['createdCount'], 200)
        saved['aliases']['N0'] = 'ROOT'; state_path.write_text(json.dumps(saved))
        invocations = len(self.bridge.invocations)
        with self.assertRaisesRegex(cli.PlanError, 'alias mapping differs'):
            cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(len(self.bridge.invocations), invocations)
        self.assertEqual(self.bridge.creation_batches, 1)

    def test_alias_export_ahead_of_state_is_reconciled_after_crash(self):
        spec = create_spec(); spec['nodes'] = [{'alias': 'N' + str(index), 'type': 'plain', 'title': 'node ' + str(index),
            'parent': {'noteId': 'ROOT'} if index == 0 else {'alias': 'N0'}, 'contentState': 'empty'} for index in range(201)]
        scope = workflow_scope(spec, spec['profile'], [node['alias'] for node in spec['nodes']])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        state_path = self.directory / 'state.json'; client = cli.Client(self.bridge, self.directory, .01)
        original = cli.workflow_write_aliases
        def export_then_interrupt(*args, **kwargs):
            result = original(*args, **kwargs)
            if args[1]['createdCount'] == 201: raise OSError('test interruption between alias export and state commit')
            return result
        with mock.patch.object(cli, 'workflow_write_aliases', side_effect=export_then_interrupt), self.assertRaisesRegex(OSError, 'test interruption'):
            cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(cli.load(state_path)['createdCount'], 200)
        result = cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(result['phase'], 'complete'); self.assertEqual(result['createdCount'], 201)
        self.assertEqual(self.bridge.creation_batches, 2)

    def test_creation_capacity_uses_the_native_complete_projection_budget(self):
        capacity = cli.creation_capacity({'nodes': range(10000)})
        self.assertEqual(capacity, 195)
        self.assertLessEqual((10000 + capacity) * (capacity + 1), 2000000)
        self.assertGreater((10000 + capacity + 1) * (capacity + 2), 2000000)
        self.assertEqual(cli.creation_capacity({'nodes': range(19999)}), 1)
        with self.assertRaises(cli.PlanError): cli.creation_capacity({'nodes': range(20000)})

    def restored_workflow(self):
        spec = create_spec(); scope = workflow_scope(spec, spec['profile'], ['NEW'])
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        state_path = self.directory / 'state.json'; client = cli.Client(self.bridge, self.directory, .01)
        state = cli.run_workflow(client, workflow, state_path, True)
        self.bridge.current = snapshot()
        recovery = {'schema': 'mnkb.organization-recovery-result.v1', 'state': 'complete', 'restoreSent': True,
            'requestId': workflow['workflowId'], 'studySetId': 'STUDY', 'workflowHash': workflow['workflowHash'],
            'indexCaptureHash': state['indexCapture']['captureHash'], 'recoverySnapshotId': state['recoverySnapshotId'],
            'nativeResult': {'restored': True, 'topicid': 'STUDY', 'snapshotId': state['recoverySnapshotId']}}
        return client, workflow, state_path, recovery

    def test_index_capture_precedes_all_native_workflow_writes(self):
        client, workflow, state_path, recovery = self.restored_workflow()
        self.assertLess(self.bridge.actions.index('indexCapture'), self.bridge.actions.index('createApply'))
        state = cli.load(state_path)
        self.assertEqual(state['indexCapture']['beforeRevision'], workflow['beforeRevision'])
        self.assertEqual(state['indexCapture']['bindingHash'], workflow['workflowHash'])
        original_batches = self.bridge.creation_batches
        result = cli.workflow_reconcile_index(client, workflow, state_path, recovery)
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(result['nativeRestoreResent'], False)
        self.assertEqual(self.bridge.creation_batches, original_batches)
        self.assertEqual(self.bridge.actions[-1], 'indexReconcile')
        self.assertEqual(cli.load(state_path)['indexRecovery']['status'], 'complete')

    def test_index_recovery_rejects_wrong_restore_evidence_before_transport(self):
        client, workflow, state_path, recovery = self.restored_workflow()
        for field, value in [('workflowHash', 'f' * 64), ('indexCaptureHash', 'f' * 64), ('recoverySnapshotId', 'OTHER'),
                ('state', 'unknown'), ('studySetId', 'OTHER'), ('requestId', 'OTHER')]:
            wrong = dict(recovery); wrong[field] = value; before = len(self.bridge.invocations)
            with self.assertRaisesRegex(cli.PlanError, 'exact workflow and version'):
                cli.workflow_reconcile_index(client, workflow, state_path, wrong)
            self.assertEqual(len(self.bridge.invocations), before)

    def test_index_recovery_unknown_is_durable_and_only_index_is_retried(self):
        client, workflow, state_path, recovery = self.restored_workflow()
        with mock.patch.object(client, 'send', side_effect=cli.PlanError('Completion unknown; request was not resent.')) as request:
            result = cli.workflow_reconcile_index(client, workflow, state_path, recovery)
        self.assertEqual(result['status'], 'unknown')
        self.assertEqual(cli.load(state_path)['indexRecovery']['status'], 'unknown')
        request.assert_called_once()
        self.assertEqual(request.call_args[0][0], 'indexReconcile')
        batches = self.bridge.creation_batches
        self.assertEqual(cli.workflow_reconcile_index(client, workflow, state_path, recovery)['status'], 'complete')
        self.assertEqual(self.bridge.creation_batches, batches)

    def test_completed_index_reply_with_bad_capture_or_stage_ids_is_failed(self):
        client, workflow, state_path, recovery = self.restored_workflow()
        ids = [stage['requestId'] for stage in cli.load(state_path)['stages'] if stage['kind'] == 'create']
        for capture_hash, receipt_ids in [('f' * 64, ids), ('d' * 64, ['OTHER'])]:
            reply = {'state': 'complete', 'result': {'status': 'complete', 'captureHash': capture_hash, 'creationReceiptIds': receipt_ids}}
            with mock.patch.object(client, 'send', return_value=reply):
                result = cli.workflow_reconcile_index(client, workflow, state_path, recovery)
            self.assertEqual(result['status'], 'failed')
            self.assertEqual(cli.load(state_path)['indexRecovery']['status'], 'failed')
            self.assertIn('does not match', result['error'])

    def test_advanced_workflow_cannot_invent_an_index_capture_after_writing(self):
        client, workflow, state_path, recovery = self.restored_workflow()
        state = cli.load(state_path); state.pop('indexCapture'); state_path.write_text(json.dumps(state))
        before = len(self.bridge.invocations)
        with self.assertRaisesRegex(cli.PlanError, 'without a bound index capture'):
            cli.run_workflow(client, workflow, state_path, True)
        self.assertEqual(len(self.bridge.invocations), before)

    def test_canonical_hash_batch_matches_each_original_node_digest(self):
        values = [{'中文标题': '测度\n空间 \" Σ', 'nested': [True, None, {'p': .125, 'small': 1e-8}]},
            {'type': 'plain', 'alias': 'X', 'title': '', 'parent': None, 'contentState': 'empty'},
            {'a': ['包含', '所属'], 'z': 0}]
        with mock.patch.object(cli.subprocess, 'run', wraps=cli.subprocess.run) as process:
            batch = REAL_CORE(values, 'hashes')
            self.assertEqual(process.call_count, 1)
        self.assertEqual(batch, [REAL_CORE(value) for value in values])
        spec = create_spec(); spec['nodes'] = [dict(spec['nodes'][0], alias='N' + str(i)) for i in range(2720)]
        virtual_workflow = {'createNodes': spec['nodes']}
        with mock.patch.object(cli, 'core', side_effect=hash_json) as digest:
            projected, _ = cli.virtual_creation_snapshot(virtual_workflow, snapshot())
        digest.assert_called_once_with(spec['nodes'], 'hashes')
        self.assertEqual(len(projected['nodes']), 2722)
        self.assertEqual(projected['nodes'][-1]['contentDigest'], hash_json(spec['nodes'][-1]))

    def test_workflow_bindings_and_original_uuid_guard(self):
        spec = create_spec(); scope = workflow_scope(spec, spec['profile'], ['NEW'])
        for mutate in [lambda value: value.update(planningHash='wrong'), lambda value: value.update(profileHash='wrong'), lambda value: value.update(studySetId='OTHER')]:
            altered = json.loads(json.dumps(scope)); mutate(altered)
            with self.assertRaises(cli.PlanError): cli.prepare_workflow(spec, altered, spec['profile'], snapshot(), True)
        workflow = cli.prepare_workflow(spec, scope, spec['profile'], snapshot(), True)
        workflow['profile']['syncRelations'] = True
        with self.assertRaisesRegex(cli.PlanError, 'binding changed'): cli.validate_workflow(workflow)



class RecoveryBridge:
    def __init__(self, output):
        self.output = output
        self.calls = []
        self.versions = {'items': [{'snapshotId': 'RECOVERY', 'restorable': True}]}
        self.restored = {'topicid': 'STUDY', 'snapshotId': 'RECOVERY', 'restored': True, 'protectionSnapshotId': 'PROTECTION'}
        self.error = None

    def call(self, route, body=None):
        self.calls.append((route, body))
        if route == '/study-sets/STUDY/snapshots' and body is None:
            return self.versions
        if route == '/snapshots/RECOVERY/restore' and body == {'confirm': True}:
            persisted = cli.load(self.output)
            if persisted['state'] != 'unknown' or persisted['restoreSent'] is not True:
                raise AssertionError('The unknown-outcome checkpoint must exist before the one restore request.')
            if self.error:
                raise self.error
            return self.restored
        raise AssertionError('Recovery must not export, read context, switch windows or send another mutation: ' + route)


class RecoveryClientTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.source = self.directory / 'receipt.json'
        self.receipt = {'schema': 'mnkb.organization-receipt.v1', 'databaseFolder': str(self.directory), 'requestId': 'PLAN', 'studySetId': 'STUDY', 'recoverySnapshotId': 'RECOVERY'}
        self.source.write_text(json.dumps(self.receipt))
        self.output = self.directory / 'recovered.json'
        self.bridge = RecoveryBridge(self.output)
        self.identity = mock.patch.object(cli, 'verified_database_identity', side_effect=lambda bridge, folder, timeout=60: {'schema':'mnkb.organization-result.v1','action':'identity','state':'complete','result':{'schema':'mnkb.organization-identity.v1','databaseFolder':folder,'studySetId':'UNRELATED'}})
        self.identity_mock = self.identity.start()

    def tearDown(self):
        self.identity.stop()
        self.temp.cleanup()

    def run_recover(self):
        with mock.patch.object(cli, 'Bridge', return_value=self.bridge), contextlib.redirect_stdout(io.StringIO()) as output:
            code = cli.main(['recover', str(self.source), '--confirm', '--output', str(self.output)])
        return code, json.loads(output.getvalue())

    def test_recovery_works_after_switching_to_an_unrelated_study_set(self):
        code, result = self.run_recover()
        self.assertEqual(code, 0)
        self.assertEqual(result['state'], 'complete')
        self.assertEqual(cli.load(self.output)['nativeResult']['protectionSnapshotId'], 'PROTECTION')
        self.assertEqual(cli.load(self.output)['indexStatus'], 'pending')
        self.assertTrue(cli.load(self.output)['nativeOnly'])
        self.assertEqual([route for route, _ in self.bridge.calls], ['/study-sets/STUDY/snapshots', '/snapshots/RECOVERY/restore'])

    def test_legacy_recovery_preserves_old_file_and_verifies_live_database_twice(self):
        original = self.source.read_bytes()
        self.assertEqual(self.run_recover()[0], 0)
        self.assertEqual(self.source.read_bytes(), original)
        self.assertEqual(self.identity_mock.call_count, 3)
        saved = cli.load(self.output)
        self.assertEqual(saved['databaseFolder'], str(self.directory.resolve()))
        self.assertEqual(saved['databaseIdentityBefore']['result']['studySetId'], 'UNRELATED')
        self.assertFalse(any('addon-command' in route for route, _ in self.bridge.calls))

    def test_database_binding_failure_sends_no_native_restore(self):
        self.identity_mock.side_effect = cli.PlanError('Live database identity mismatch')
        code, result = self.run_recover()
        self.assertEqual(code, 2); self.assertFalse(result['restoreSent']); self.assertEqual(self.bridge.calls, [])
        self.assertIn('identity mismatch', result['error'])

    def test_database_changes_after_version_listing_prevent_restore_dispatch(self):
        self.identity_mock.side_effect = [{'state':'complete'}, cli.PlanError('database changed before dispatch')]
        code, result = self.run_recover()
        self.assertEqual(code, 2); self.assertFalse(result['restoreSent']); self.assertEqual(len(self.bridge.calls), 1)

    def test_final_database_identity_failure_preserves_single_native_result_as_unknown(self):
        self.identity_mock.side_effect = [{'state':'complete'}, {'state':'complete'}, cli.PlanError('database changed')]
        code, result = self.run_recover()
        self.assertEqual(code, 2); self.assertEqual(result['state'], 'unknown')
        self.assertEqual(len(self.bridge.calls), 2)
        self.assertTrue(cli.load(self.output)['nativeResult']['restored'])

    def test_missing_or_conflicting_recovery_database_is_rejected_before_bridge(self):
        self.receipt.pop('databaseFolder'); self.source.write_text(json.dumps(self.receipt))
        with self.assertRaisesRegex(cli.PlanError, 'no database binding'): self.run_recover()
        self.assertEqual(self.bridge.calls, []); self.assertEqual(self.identity_mock.call_count, 0)
        self.receipt.update(databaseFolder='/one', dataDirectory='/two/data/mnkb-organization'); self.source.write_text(json.dumps(self.receipt))
        with self.assertRaisesRegex(cli.PlanError, 'bindings disagree'): self.run_recover()
        self.assertEqual(self.bridge.calls, [])

    def test_result_envelope_is_accepted_for_partial_failure_recovery(self):
        self.source.write_text(json.dumps({'schema': 'mnkb.organization-result.v1', 'state': 'failed', 'result': self.receipt}))
        self.assertEqual(self.run_recover()[0], 0)
        self.assertEqual(len(self.bridge.calls), 2)

    def test_open_target_is_explicit_failure_without_switch_or_retry(self):
        self.bridge.error = cli.BridgeError(409, {'error': {'code': 'STUDY_SET_IN_USE', 'message': 'Target study set is open'}})
        code, result = self.run_recover()
        self.assertEqual(code, 2)
        self.assertEqual(result['state'], 'failed')
        self.assertIn('STUDY_SET_IN_USE', result['error'])
        self.assertEqual(len(self.bridge.calls), 2)
        self.assertEqual(cli.load(self.output)['state'], 'failed')

    def test_lost_restore_response_is_unknown_and_never_resent(self):
        for index, error in enumerate([TimeoutError(), ConnectionError(), urllib.error.URLError('lost reply'),
                                       json.JSONDecodeError('broken response', '', 0), cli.BridgeError(500, {'error': {'code': 'SERVER_ERROR'}})]):
            with self.subTest(error=type(error).__name__):
                self.output = self.directory / ('unknown-' + str(index) + '.json')
                self.bridge = RecoveryBridge(self.output); self.bridge.error = error
                code, result = self.run_recover()
                self.assertEqual(code, 2)
                self.assertEqual(result['state'], 'unknown')
                self.assertEqual(cli.load(self.output)['recoverySnapshotId'], 'RECOVERY')
                self.assertEqual(len(self.bridge.calls), 2)

    def test_restore_response_identity_must_match_the_verified_point(self):
        for index, response in enumerate([{'restored': True, 'topicid': 'OTHER', 'snapshotId': 'RECOVERY'},
                                        {'restored': True, 'topicid': 'STUDY', 'snapshotId': 'OTHER'},
                                        {'restored': False, 'topicid': 'STUDY', 'snapshotId': 'RECOVERY'}]):
            with self.subTest(response=response):
                self.output = self.directory / ('mismatch-' + str(index) + '.json')
                self.bridge = RecoveryBridge(self.output); self.bridge.restored = response
                code, result = self.run_recover()
                self.assertEqual(code, 2)
                self.assertEqual(result['state'], 'unknown')
                self.assertEqual(cli.load(self.output)['nativeResult'], response)
                self.assertEqual(len(self.bridge.calls), 2)

    def test_explicit_wrong_study_or_ambiguous_version_listing_prevents_restore(self):
        for index, listing in enumerate([
            {'topicid':'OTHER','items':[{'snapshotId':'RECOVERY','restorable':True}]},
            {'items':[{'snapshotId':'RECOVERY','restorable':True,'studySetId':'OTHER'}]},
            {'items':[{'snapshotId':'RECOVERY','restorable':True},{'snapshotId':'RECOVERY','restorable':True}]}
        ]):
            self.output = self.directory / ('listing-' + str(index) + '.json'); self.bridge.output = self.output; self.bridge.versions = listing; self.bridge.calls.clear()
            code, result = self.run_recover(); self.assertEqual(code, 2); self.assertFalse(result['restoreSent']); self.assertEqual(len(self.bridge.calls), 1)

    def test_missing_or_nonrestorable_point_prevents_restore(self):
        self.bridge.versions = {'items': [{'snapshotId': 'RECOVERY', 'restorable': False}]}
        code, result = self.run_recover()
        self.assertEqual(code, 2)
        self.assertEqual(result['restoreSent'], False)
        self.assertEqual(len(self.bridge.calls), 1)

    def test_missing_recovery_id_and_existing_output_prevent_all_api_calls(self):
        self.receipt.pop('recoverySnapshotId'); self.source.write_text(json.dumps(self.receipt))
        with self.assertRaisesRegex(cli.PlanError, 'no valid native recovery point'):
            self.run_recover()
        self.assertEqual(self.bridge.calls, [])
        self.output.write_text('original evidence')
        with self.assertRaisesRegex(cli.PlanError, 'Output already exists'):
            self.run_recover()
        self.assertEqual(self.output.read_text(), 'original evidence')
        self.assertEqual(self.bridge.calls, [])

    def test_output_must_be_writable_before_any_api_call(self):
        parent = self.directory / 'not-directory'; parent.write_text('retained')
        self.output = parent / 'result.json'
        self.bridge.output = self.output
        with self.assertRaises(OSError):
            self.run_recover()
        self.assertEqual(self.bridge.calls, [])

    def test_restore_confirmation_is_required(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            cli.main(['recover', str(self.source), '--output', str(self.output)])
        self.assertEqual(self.bridge.calls, [])


class ExplicitIndexRetryTests(unittest.TestCase):
    def test_reconcile_never_implicitly_retries_failed_index(self):
        for kind in ('create', 'change'):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as temp:
                files = Path(temp)
                cli.save(files / 'plan.json', {'before': snapshot()})
                state = {'active': {'kind': kind, 'planFile': 'plan.json', 'requestId': 'STAGE', 'planHash': 'a' *64, 'dispatched': True}}
                client = mock.Mock()
                client.send.return_value = {'state': 'complete', 'result': {'planHash': 'a' *64, 'status': 'complete', 'index': {'status': 'failed', 'error': 'guard-failed'}}}
                persisted = mock.Mock()
                self.assertFalse(cli.workflow_reconcile(client, {}, state, files, persisted))
                self.assertEqual(state['phase'], 'needs-index')
                self.assertIn('No index retry was sent', state['error'])
                self.assertEqual(client.send.call_count, 1)
                self.assertEqual(client.send.call_args.args[0], 'createStatus' if kind == 'create' else 'status')
                client.export.assert_not_called()
                persisted.assert_called_once()


if __name__ == '__main__':
    unittest.main()
