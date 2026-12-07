#!/usr/bin/env python3
"""Local-only client for the permanent MN KnowledgeBase organization commands."""
import argparse
import base64
import contextlib
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

ADDON = 'marginnote.extension.mnknowledgebase'
CONTAINER = Path.home() / 'Library/Containers/QReader.MarginStudy.easy/Data/Library'
MAX_BYTES = 20 * 1024 * 1024


class PlanError(RuntimeError):
    pass


class CommandNotDispatchedError(PlanError):
    """The read-only offer failed before any addon-command POST was attempted."""


class CommandNotOfferedError(CommandNotDispatchedError):
    """GET completed, but the exact command binding was absent; no POST occurred."""


class BridgeError(PlanError):
    def __init__(self, status, result):
        self.status, self.result = status, result
        super().__init__('Bridge rejected request: ' + json.dumps(result.get('error', {}) if isinstance(result, dict) else {'message': 'Malformed Bridge error response'}, ensure_ascii=False))


def parse_json(data):
    def object_pairs(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise PlanError('Duplicate JSON field: ' + key)
            value[key] = item
        return value

    def reject_constant(value):
        raise PlanError('Non-finite JSON value: ' + value)

    return json.loads(data, object_pairs_hook=object_pairs, parse_constant=reject_constant)


def load(path):
    with Path(path).open('rb') as handle:
        data = handle.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise PlanError('Input exceeds 20 MiB; split the plan.')
    return parse_json(data)


def save(path, value):
    if not path:
        return
    path = Path(path)
    encoded = json.dumps(value, ensure_ascii=False, indent=2) + '\n'
    if len(encoded.encode()) > MAX_BYTES:
        encoded = json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n'
    if len(encoded.encode()) > MAX_BYTES:
        raise PlanError('Saved artifact exceeds 20 MiB; complete data was not truncated.')
    path.parent.mkdir(parents=True, exist_ok=True)
    # Evidence and plans are never silently overwritten.
    with path.open('x', encoding='utf-8') as handle:
        handle.write(encoded)


def core(value, kind='hash'):
    module = Path(__file__).resolve().parents[1] / 'src' / 'modules' / 'KnowledgeBasePlanCore.js'
    script = "const fs=require('node:fs'),c=require(process.argv[1]),v=JSON.parse(fs.readFileSync(0,'utf8')),hash=x=>require('node:crypto').createHash('sha256').update(c.canonical(x)).digest('hex');if(process.argv[2]==='plan')c.prepare(v);if(process.argv[2]==='snapshot')c.validateSnapshot(v);if(process.argv[2]==='writable')c.requireWritableSnapshot(v);if(process.argv[2]==='hashes'){if(!Array.isArray(v))throw Error('hash batch requires array');process.stdout.write(JSON.stringify(v.map(hash)));}else process.stdout.write(hash(v));"
    result = subprocess.run(['node', '-e', script, str(module), kind], input=json.dumps(value, ensure_ascii=False), text=True, capture_output=True)
    if result.returncode:
        raise PlanError('Plan validation failed: ' + result.stderr[-1500:])
    if kind == 'hashes':
        hashes = parse_json(result.stdout)
        if (not isinstance(hashes, list) or len(hashes) != len(value)
                or any(not isinstance(item, str) or not re.fullmatch(r'[a-f0-9]{64}', item) for item in hashes)):
            raise PlanError('Canonical hash batch result is inconsistent.')
        return hashes
    return result.stdout


def bound_run_command(database_folder, request_id, request_hash):
    digest = core({'databaseFolder': database_folder, 'requestId': request_id, 'requestHash': request_hash})
    # The host permits at most 64 ASCII letters/digits/underscores. Base32
    # carries all 256 SHA bits in 52 characters; the fixed prefix makes 59.
    return 'mnkbRun' + base64.b32encode(bytes.fromhex(digest)).decode('ascii').rstrip('=')


def require_writable_snapshot(snapshot):
    if snapshot.get('schema') != 'mnkb.organization-snapshot.v2':
        raise PlanError('snapshot-v1-read-only: Export a fresh v2 snapshot and prepare a new plan; old hashes are never migrated.')
    core(snapshot, 'writable')
    return snapshot


class Bridge:
    def __init__(self):
        discovery = json.loads((CONTAINER / 'Application Support/MNAgentBridge/bridge.json').read_text())
        self.base = 'http://127.0.0.1:' + str(int(discovery['port'])) + '/bridge/v1'
        self.token = (Path.home() / '.config/mn-bridge/token').read_text().strip()

    def call(self, path, body=None):
        request = urllib.request.Request(self.base + path, data=None if body is None else json.dumps(body, ensure_ascii=False).encode(),
                                         headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'})
        try:
            # Large bound requests can make the read-only command enumeration
            # expensive. A longer GET deadline does not resend or extend a POST.
            with urllib.request.urlopen(request, timeout=180 if body is None else 25) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            result = json.loads(error.read())
            raise BridgeError(error.code, result) from None

    def invoke(self, note_id, command, progress=None):
        route = '/notes/' + urllib.parse.quote(note_id, safe='')
        def record(phase, **details):
            if progress is not None:
                progress(phase, **details)
        record('offer-started', commandPostAttempted=False)
        try:
            response = self.call(route + '/addon-commands')
            if (not isinstance(response, dict) or not isinstance(response.get('commands'), list)
                    or any(not isinstance(row, dict) for row in response['commands'])):
                raise PlanError('Malformed addon command offer.')
            offered = response['commands']
        except Exception as error:
            record('offer-failed', commandPostAttempted=False, errorType=type(error).__name__)
            raise CommandNotDispatchedError('The read-only command offer was not confirmed. No addon command POST was sent. '
                                            + type(error).__name__ + ': ' + str(error)) from error
        record('offer-returned', commandPostAttempted=False)
        if not any(row.get('addon') == ADDON and row.get('commandId') == command for row in offered):
            record('command-not-offered', commandPostAttempted=False)
            raise CommandNotOfferedError('The exact organization command was not offered by the live study set. No addon command POST was sent.')
        # A timeout is an unknown outcome, never an instruction to resend a write.
        record('post-started', commandPostAttempted=True)
        try:
            response = self.call(route + '/addon-command', {'addon': ADDON, 'commandId': command, 'confirm': True})
        except Exception as error:
            record('post-unknown', commandPostAttempted=True, errorType=type(error).__name__)
            raise
        record('post-returned', commandPostAttempted=True)
        return response


class Client:
    def __init__(self, bridge, directory=None, timeout=60):
        self.bridge, self.directory, self.timeout = bridge, Path(directory) if directory else None, timeout
        context = bridge.call('/context')
        if context.get('available') is False:
            raise PlanError('MarginNote is busy or unavailable; the current study set was not confirmed. No mutation was sent.')
        self.study = context.get('studySet', {}).get('topicid')
        if not self.study:
            raise PlanError('Open the intended study set first.')
        self.control = next((row['noteid'] for row in context.get('selectedNotes', []) if row.get('noteid')), None)
        if not self.control:
            nodes = bridge.call('/study-sets/' + self.study + '/tree?limit=1').get('nodes', [])
            self.control = nodes[0]['noteid'] if nodes else None
        if not self.control:
            raise PlanError('The study set has no usable control card.')

    def candidates(self):
        if self.directory:
            return [self.directory / 'snapshot.json']
        return [p / 'snapshot.json' for p in (CONTAINER / 'Private Documents/MN4NotebookDatabase').glob('*/data/mnkb-organization')]

    def export(self):
        before = {str(p): p.stat().st_mtime_ns for p in self.candidates() if p.exists()}
        status_before = {str(p.with_name('export-status.json')): p.with_name('export-status.json').stat().st_mtime_ns
                         for p in self.candidates() if p.with_name('export-status.json').exists()}
        transport_error = None
        try:
            self.bridge.invoke(self.control, 'mnkbOrganizationExport')
        except (TimeoutError, ConnectionError, urllib.error.URLError) as error:
            # Export is read-only. Reconcile a saved snapshot without resending the selector.
            transport_error = type(error).__name__
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            found = []
            for path in self.candidates():
                try:
                    status_path = path.with_name('export-status.json')
                    if status_path.exists() and status_path.stat().st_mtime_ns != status_before.get(str(status_path)):
                        status = load(status_path)
                        if status.get('schema') == 'mnkb.organization-export.v1' and status.get('studySetId') == self.study and status.get('state') == 'failed':
                            raise PlanError('Host snapshot export failed: ' + str(status.get('error')))
                    if path.stat().st_mtime_ns == before.get(str(path)):
                        continue
                    value = load(path)
                    if value.get('studySetId') == self.study:
                        core(value, 'snapshot')
                        found.append((path, value))
                except (OSError, ValueError):
                    continue
            if len(found) > 1:
                raise PlanError('Multiple database profiles responded; specify --data-dir.')
            if found:
                self.directory = found[0][0].parent
                return found[0][1]
            time.sleep(.2)
        raise PlanError('Snapshot export was not confirmed; no mutation was sent.' + (' Transport: ' + transport_error + '.' if transport_error else ''))

    def send(self, action, plan=None, receipt_id=None, recovery=None, binding_hash=None, creation_receipt_ids=None):
        if action in ('retryIndex', 'createRetryIndex', 'indexReconcile'):
            identifier(receipt_id, 'retry receipt ID')
            namespace = 'receipts' if action == 'retryIndex' else 'creations' if action == 'createRetryIndex' else 'index-recovery'
            before = self.directory / namespace / (receipt_id + '.before.json')
            require_writable_snapshot(load(before))
        request = {'schema': 'mnkb.organization-request.v1', 'requestId': 'cli-' + uuid.uuid4().hex, 'action': action}
        if plan is not None:
            require_writable_snapshot(plan['before'])
            request['plan'] = plan
        if receipt_id is not None:
            request['receiptId'] = receipt_id
        if binding_hash is not None:
            request['bindingHash'] = binding_hash
        if creation_receipt_ids is not None:
            request['creationReceiptIds'] = creation_receipt_ids
        if action in ('apply', 'retryIndex', 'createApply', 'createRetryIndex', 'indexReconcile'):
            request['confirm'] = True
        if recovery:
            request['recoverySnapshotId'] = recovery
        expected = core(request)
        expected_plan_hash = core(plan) if plan is not None else None
        command = 'mnkbOrganizationIdentity' if action == 'identity' else bound_run_command(str(self.directory.resolve().parent.parent), request['requestId'], expected)
        result_path = self.directory / 'results' / (request['requestId'] + '.json')
        temporary = self.directory / ('request-' + request['requestId'] + '.tmp')
        temporary.write_text(json.dumps(request, ensure_ascii=False), encoding='utf-8')
        os.replace(temporary, self.directory / 'request.json')
        trace_path = self.directory / 'client-transports' / (request['requestId'] + '.json')
        trace = {'schema': 'mnkb.client-transport-trace.v1', 'requestId': request['requestId'], 'requestHash': expected,
                 'action': action, 'studySetId': self.study, 'databaseFolder': str(self.directory.resolve().parent.parent),
                 'commandId': command, 'commandPostAttempted': False, 'events': []}
        def progress(phase, **details):
            if trace['commandPostAttempted'] and details.get('commandPostAttempted') is False:
                raise PlanError('Transport evidence cannot erase an attempted POST.')
            trace.update(phase=phase, **details)
            trace['events'].append({'phase': phase, 'recordedAt': time.time(), **details})
            durable_transport_trace(trace_path, trace)
        trace.update(phase='request-written')
        trace['events'].append({'phase': 'request-written', 'recordedAt': time.time(), 'commandPostAttempted': False})
        durable_transport_trace(trace_path, trace, reserve=True)
        transport_error = None
        try:
            response = self.bridge.invoke(self.control, command, progress=progress)
            if response.get('ran') is not True:
                transport_error = 'selector-not-invoked'
        except CommandNotDispatchedError:
            raise
        except (TimeoutError, ConnectionError, urllib.error.URLError, PlanError) as error:
            transport_error = type(error).__name__
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            confirmed_result = None
            if result_path.exists():
                try:
                    result = load(result_path)
                    if (not isinstance(result, dict) or result.get('schema') != 'mnkb.organization-result.v1'
                            or result.get('requestId') != request['requestId'] or result.get('requestHash') != expected
                            or result.get('action') != action or result.get('state') not in ('running', 'complete', 'failed')):
                        raise PlanError('Result correlation failed; no retry performed.')
                    if result.get('state') in ('complete', 'failed'):
                        payload = result.get('result')
                        if payload is None:
                            if result['state'] == 'complete' and action not in ('status', 'createStatus'):
                                raise PlanError('Result payload is missing; no retry performed.')
                        else:
                            schema = {'identity': 'mnkb.organization-identity.v1', 'indexCapture': 'mnkb.index-capture.v1', 'indexReconcile': 'mnkb.index-recovery-receipt.v1', 'preview': 'mnkb.organization-preview.v1', 'createPreview': 'mnkb.create-preview.v1'}.get(action, 'mnkb.create-receipt.v1' if action in ('createApply', 'createStatus', 'createRetryIndex') else 'mnkb.organization-receipt.v1')
                            plan_id = plan['requestId'] if plan is not None else receipt_id
                            if (not isinstance(payload, dict) or payload.get('schema') != schema
                                    or payload.get('requestId') != plan_id or payload.get('studySetId') != self.study
                                    or (expected_plan_hash is not None and payload.get('planHash') != expected_plan_hash)
                                    or (binding_hash is not None and payload.get('bindingHash') != binding_hash)):
                                raise PlanError('Result payload correlation failed; no retry performed.')
                        if transport_error:
                            result['transportReconciliation'] = {'error': transport_error, 'resent': False}
                        confirmed_result = result
                except (OSError, ValueError):
                    pass
            if confirmed_result is not None:
                try:
                    progress('result-confirmed', resultState=confirmed_result['state'])
                except (OSError, ValueError, PlanError) as error:
                    raise PlanError('The original native result is confirmed ' + confirmed_result['state']
                                    + ', but client transport evidence could not be persisted: ' + str(error)
                                    + '. Persistent result: ' + str(result_path)) from error
                return confirmed_result
            time.sleep(.25)
        suffix = ' Query status for plan ' + str(plan.get('requestId')) + '.' if plan else ''
        progress('completion-unknown')
        raise PlanError('Completion unknown; request was not resent.' + suffix + ' Persistent result: ' + str(result_path))

    @contextlib.contextmanager
    def lock(self):
        with (self.directory / 'cli.lock').open('a') as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise PlanError('Another organization client is running; no request sent.') from None
            yield

    def recovery_point(self, plan):
        route = '/study-sets/' + self.study + '/snapshots'
        created = self.bridge.call(route, {'description': 'MNKB organization: ' + plan['requestId']})
        snapshot_id = created.get('snapshotId')
        rows = self.bridge.call(route).get('items', [])
        if created.get('topicid') != self.study or not any(row.get('snapshotId') == snapshot_id and row.get('restorable') is True for row in rows):
            raise PlanError('Native recovery point was not verified; no card mutation sent.')
        return snapshot_id


def identifier(value, label='identifier'):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', value):
        raise PlanError('Invalid ' + label + '.')
    return value


def exact_fields(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= set(value) or set(value) - set(required) - set(optional):
        raise PlanError('Unsupported or missing fields.')


def validate_create_profile(profile):
    exact_fields(profile, ('schema', 'syncRelations', 'indexSources', 'types'), ('nativeCarrier',))
    if profile['schema'] != 'mnkb.create-profile.v1' or type(profile['syncRelations']) is not bool:
        raise PlanError('Explicit creation profile and syncRelations are required.')
    if 'nativeCarrier' in profile:
        carrier = profile['nativeCarrier']; exact_fields(carrier, ('docMd5', 'startPage', 'endPage'))
        if (not isinstance(carrier['docMd5'], str) or not re.fullmatch(r'(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{64})', carrier['docMd5'])
                or type(carrier['startPage']) is not int or carrier['startPage'] != 0
                or type(carrier['endPage']) is not int or carrier['endPage'] != 0):
            raise PlanError('Native carrier must explicitly bind a document hash and zero page metadata.')
    sources = profile['indexSources']
    if not isinstance(sources, list) or any(not isinstance(source, str) or source not in ('main', 'intermediate', 'history-card', 'literature-classification') for source in sources) or len(set(sources)) != len(sources):
        raise PlanError('Explicit, distinct creation indexSources are required.')
    roles = {'归类', '定义', '命题', '例子', '反例', '思想方法', '问题', 'plain'}
    if not isinstance(profile['types'], dict) or not profile['types'] or set(profile['types']) - roles:
        raise PlanError('Creation profile contains an unsupported role.')
    for role, value in profile['types'].items():
        exact_fields(value, ('colorIndex', 'fields'))
        fields = value['fields']
        if (type(value['colorIndex']) is not int or not 0 <= value['colorIndex'] <= 15 or not isinstance(fields, list)
                or len(fields) > 32 or any(not isinstance(field, str) or not field.strip() or len(field) > 100 for field in fields)
                or len(set(fields)) != len(fields) or (role == 'plain' and fields)):
            raise PlanError('Invalid explicit color or fields for creation role ' + role + '.')
    return profile


def order_create_nodes(nodes, profile):
    if not isinstance(nodes, list) or not nodes or len(nodes) > 20000:
        raise PlanError('Creation nodes must contain 1–20000 explicit aliases.')
    by_alias = {}
    for node in nodes:
        exact_fields(node, ('alias', 'type', 'title', 'parent', 'contentState'))
        alias = identifier(node['alias'], 'creation alias')
        if (alias in by_alias or not isinstance(node['type'], str) or node['type'] not in profile['types'] or not isinstance(node['title'], str)
                or len(node['title']) > 10000 or node['contentState'] != 'empty'):
            raise PlanError('Duplicate alias, unsupported role or invalid creation title/content.')
        parent = node['parent']
        if parent is not None:
            if not isinstance(parent, dict) or set(parent) not in ({'noteId'}, {'alias'}):
                raise PlanError('Creation parent must be null, noteId or alias.')
            identifier(next(iter(parent.values())), 'creation parent')
        by_alias[alias] = node
    ordered, emitted, remaining = [], set(), list(nodes)
    while remaining:
        ready = [node for node in remaining if node['parent'] is None or 'noteId' in node['parent'] or node['parent']['alias'] in emitted]
        if not ready:
            raise PlanError('Creation aliases contain a cycle or an unresolved parent.')
        for node in ready:
            ordered.append(node); emitted.add(node['alias'])
        remaining = [node for node in remaining if node['alias'] not in emitted]
    return ordered


def make_create_plan(spec, snapshot):
    require_writable_snapshot(snapshot)
    exact_fields(spec, ('schema', 'profile', 'nodes'), ('requestId',))
    if spec['schema'] != 'mnkb.create-spec.v1':
        raise PlanError('Unsupported creation spec.')
    profile = validate_create_profile(spec['profile'])
    nodes = order_create_nodes(spec['nodes'], profile)
    if len(nodes) > 200:
        raise PlanError('A native creation plan supports at most 200 nodes; use a creation workflow for larger inventories.')
    if len(nodes) > creation_capacity(snapshot):
        raise PlanError('Creation count exceeds the complete native node/projection budget.')
    known = {node['id'] for node in snapshot['nodes']}
    for node in nodes:
        if node['parent'] and 'noteId' in node['parent'] and node['parent']['noteId'] not in known:
            raise PlanError('Creation target is not in the complete current study-set snapshot.')
    result = {'schema': 'mnkb.create-plan.v1', 'requestId': spec.get('requestId', 'create-' + uuid.uuid4().hex),
              'studySetId': snapshot['studySetId'], 'before': snapshot, 'profile': profile, 'nodes': nodes}
    identifier(result['requestId'], 'creation request ID')
    if len(json.dumps(result, ensure_ascii=False).encode()) > MAX_BYTES:
        raise PlanError('Creation plan exceeds 20 MiB.')
    return result


def validate_create_plan(plan):
    exact_fields(plan, ('schema', 'requestId', 'studySetId', 'before', 'profile', 'nodes'))
    if plan['schema'] != 'mnkb.create-plan.v1' or plan['studySetId'] != plan['before'].get('studySetId'):
        raise PlanError('Unsupported or cross-study creation plan.')
    core(plan['before'], 'snapshot')
    expected = make_create_plan({'schema': 'mnkb.create-spec.v1', 'requestId': plan['requestId'], 'profile': plan['profile'], 'nodes': plan['nodes']}, plan['before'])
    if expected != plan:
        raise PlanError('Creation plan aliases must be in reviewed parent-first order.')
    return plan


def alias_artifact(plan, receipt):
    aliases = receipt.get('aliases')
    if (receipt.get('schema') != 'mnkb.create-receipt.v1' or receipt.get('status') != 'complete'
            or receipt.get('requestId') != plan['requestId'] or receipt.get('studySetId') != plan['studySetId']
            or receipt.get('planHash') != core(plan) or not isinstance(aliases, dict)
            or set(aliases) != {node['alias'] for node in plan['nodes']}):
        raise PlanError('Complete creation receipt and exact alias mapping are required.')
    completed = receipt.get('completed')
    if (receipt.get('operationCount') != len(plan['nodes']) or receipt.get('profile') != plan['profile']
            or not isinstance(completed, list) or len(completed) != len(plan['nodes'])):
        raise PlanError('Creation receipt profile or completed steps do not match the reviewed plan.')
    for index, (node, row) in enumerate(zip(plan['nodes'], completed)):
        parent = node['parent']; expected_parent = None if parent is None else parent.get('noteId') or aliases[parent['alias']]
        if (not isinstance(row, dict) or type(row.get('index')) is not int or row['index'] != index
                or row.get('alias') != node['alias'] or row.get('id') != aliases[node['alias']]
                or row.get('parentId') != expected_parent or row.get('title') != node['title'] or row.get('type') != node['type']):
            raise PlanError('Creation completed-step identity differs from its alias map.')
    for native_id in aliases.values(): identifier(native_id, 'created note ID')
    if len(set(aliases.values())) != len(aliases) or set(aliases.values()) & {n['id'] for n in plan['before']['nodes']}:
        raise PlanError('Created aliases reuse a pre-existing note or another alias.')
    return {'schema': 'mnkb.alias-map.v1', 'studySetId': plan['studySetId'], 'requestId': plan['requestId'],
            'planHash': core(plan), 'profileHash': core(plan['profile']), 'aliases': aliases}


def verify_created_aliases(plan, aliases, snapshot):
    known = {node['id']: node for node in snapshot['nodes']}
    for proposed in plan['nodes']:
        actual = known.get(aliases[proposed['alias']])
        parent = proposed['parent']
        expected_parent = None if parent is None else parent.get('noteId') or aliases[parent['alias']]
        if not actual or actual['title'] != proposed['title'] or actual['parentId'] != expected_parent:
            raise PlanError('Created alias identity, title or physical parent did not match the reviewed plan.')


def replace_saved(path, value):
    path = Path(path)
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    save(temporary, value)
    os.replace(temporary, path)


def durable_transport_trace(path, value, *, reserve=False):
    """Persist phase evidence before GET/POST, without storing request contents."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path if reserve else path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    with temporary.open('x', encoding='utf-8') as handle:
        json.dump(value, handle, ensure_ascii=False, separators=(',', ':'))
        handle.write('\n'); handle.flush(); os.fsync(handle.fileno())
    if not reserve:
        os.replace(temporary, path)
    descriptor = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def verified_database_identity(bridge, database_folder, timeout=60):
    directory = Path(database_folder).resolve() / 'data/mnkb-organization'
    client = Client(bridge, directory, timeout)
    with client.lock(): result = client.send('identity')
    payload = result.get('result') or {}
    if (result.get('state') != 'complete' or set(payload) != {'schema', 'databaseFolder', 'studySetId'} or payload.get('schema') != 'mnkb.organization-identity.v1'
            or payload.get('databaseFolder') != str(Path(database_folder).resolve()) or payload.get('studySetId') != client.study):
        raise PlanError('Live database identity did not match the saved recovery binding; no card plan was dispatched.')
    return result


def recovery_database_folder(receipt, data_directory=None):
    bound = receipt.get('databaseFolder')
    directory = receipt.get('dataDirectory') or receipt.get('storageDirectory') or data_directory
    if directory is not None:
        path = Path(directory)
        if not path.is_absolute() or path.parts[-2:] != ('data', 'mnkb-organization'):
            raise PlanError('Recovery data directory is not a managed organization directory.')
        inferred = str(path.resolve().parent.parent)
        if bound is not None and str(Path(bound).resolve()) != inferred:
            raise PlanError('Recovery database and storage directory bindings disagree.')
        bound = inferred
    if not isinstance(bound, str) or not Path(bound).is_absolute():
        raise PlanError('Recovery receipt has no database binding; provide its exact --data-dir or a bound native receipt.')
    if data_directory is not None and Path(data_directory).resolve() != Path(bound).resolve() / 'data/mnkb-organization':
        raise PlanError('Explicit recovery data directory does not match the saved database binding.')
    return str(Path(bound).resolve())


def recover(bridge, source, output, timeout=60, data_directory=None):
    receipt = load(source)
    if isinstance(receipt, dict) and receipt.get('schema') == 'mnkb.organization-result.v1':
        receipt = receipt.get('result')
    if not isinstance(receipt, dict) or receipt.get('schema') not in ('mnkb.organization-receipt.v1', 'mnkb.create-receipt.v1', 'mnkb.create-submission.v1', 'mnkb.organization-workflow-state.v1'):
        raise PlanError('Recovery requires a saved organization receipt or its complete result envelope.')
    study, snapshot_id, request_id = receipt.get('studySetId'), receipt.get('recoverySnapshotId'), receipt.get('requestId') or receipt.get('workflowId')
    if not all(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,100}', value) for value in (study, snapshot_id, request_id)):
        raise PlanError('The receipt has no valid native recovery point; no restore sent.')
    database_folder = recovery_database_folder(receipt, data_directory)
    result = {'schema': 'mnkb.organization-recovery-result.v1', 'databaseFolder': database_folder, 'requestId': request_id, 'studySetId': study,
              'recoverySnapshotId': snapshot_id, 'state': 'failed', 'restoreSent': False,
              'nativeOnly': True, 'indexStatus': 'pending'}
    if receipt.get('schema') == 'mnkb.organization-workflow-state.v1':
        result['workflowHash'] = receipt.get('workflowHash')
        result['indexCaptureHash'] = receipt.get('indexCapture', {}).get('captureHash')
    # Reserve a writable evidence file before any API call. Existing evidence is never replaced.
    save(output, {**result, 'state': 'running', 'phase': 'verify-recovery-point'})
    try:
        result['databaseIdentityBefore'] = verified_database_identity(bridge, database_folder, timeout)
        versions = bridge.call('/study-sets/' + urllib.parse.quote(study, safe='') + '/snapshots')
        if not isinstance(versions, dict) or not isinstance(versions.get('items'), list):
            raise PlanError('Native version listing was not verified; no restore sent.')
        matched = [row for row in versions['items'] if isinstance(row, dict) and row.get('snapshotId') == snapshot_id]
        if len(matched) != 1 or matched[0].get('restorable') is not True:
            raise PlanError('The saved native recovery point is unavailable or not restorable; no restore sent.')
        if any(key in value and value[key] != study for value in (versions, matched[0]) for key in ('topicid', 'studySetId')):
            raise PlanError('Native version listing belongs to a different study set; no restore sent.')
        result['databaseIdentityBeforeDispatch'] = verified_database_identity(bridge, database_folder, timeout)
    except (OSError, ValueError, PlanError) as error:
        result['error'] = str(error)
        replace_saved(output, result)
        return result
    result['restoreSent'] = True
    replace_saved(output, {**result, 'state': 'unknown', 'error': 'Awaiting native restore response; verify the native version before retrying.'})
    try:
        restored = bridge.call('/snapshots/' + urllib.parse.quote(snapshot_id, safe='') + '/restore', {'confirm': True})
        result['nativeResult'] = restored
        if (not isinstance(restored, dict) or restored.get('restored') is not True
                or restored.get('topicid') != study or restored.get('snapshotId') != snapshot_id):
            result.update(state='unknown', error='Restore response identity or completion was not confirmed; request was not resent.')
        else:
            try:
                result['databaseIdentityAfter'] = verified_database_identity(bridge, database_folder, timeout)
                result['state'] = 'complete'
            except (OSError, ValueError, PlanError) as error:
                result.update(state='unknown', error='Native restore returned complete but final database identity was not confirmed: ' + str(error))
    except BridgeError as error:
        # Known validation rejections do not mutate. Server failures may have an unknown outcome.
        result.update(state='failed' if error.status in (400, 401, 403, 404, 409, 422) else 'unknown', error=str(error))
    except PlanError as error:
        result.update(state='failed', error=str(error))
    except (OSError, ValueError) as error:
        result.update(state='unknown', error=type(error).__name__ + ': ' + str(error) + '; restore was not resent.')
    replace_saved(output, result)
    return result


def execute_create_plan(client, plan, checkpoint, recovery=None):
    fingerprint = core(plan)
    registry_path = client.directory / 'client-create-submissions' / (plan['requestId'] + '.json')
    registry = load(registry_path) if registry_path.exists() else None
    if registry and (registry.get('schema') != 'mnkb.create-submission.v1' or registry.get('planHash') != fingerprint
                     or registry.get('studySetId') != client.study):
        raise PlanError('Creation submission journal is bound to another plan or study set.')
    previous = client.send('createStatus', receipt_id=plan['requestId'])
    receipt = previous.get('result')
    if receipt:
        if receipt.get('planHash') != fingerprint:
            raise PlanError('Creation request ID is already bound to another plan.')
        result = {**previous, 'replayed': True}
        if registry:
            replace_saved(registry_path, {**registry, 'state': result['state'], 'transportResult': result})
        checkpoint(result)
        return result
    if previous.get('state') != 'complete':
        checkpoint(previous)
        return previous
    if registry:
        result = {**registry, 'state': 'unknown', 'error': 'An earlier creation submission has no confirmed native receipt; only query status or recover. No creation was resent.'}
        checkpoint(result)
        return result
    preview = client.send('createPreview', plan=plan)
    if preview.get('state') != 'complete':
        checkpoint(preview)
        return preview
    point = recovery or client.recovery_point(plan)
    registry = {'schema': 'mnkb.create-submission.v1', 'state': 'unknown', 'requestId': plan['requestId'],
                'studySetId': client.study, 'databaseFolder': str(client.directory.resolve().parent.parent), 'storageDirectory': str(client.directory.resolve()), 'planHash': fingerprint, 'recoverySnapshotId': point, 'resent': False}
    save(registry_path, registry)
    checkpoint(registry)
    try:
        result = client.send('createApply', plan=plan, recovery=point)
    except (OSError, ValueError, PlanError) as error:
        result = {**registry, 'error': str(error)}
    replace_saved(registry_path, {**registry, 'state': result['state'], 'transportResult': result})
    checkpoint(result)
    return result


def native_limits():
    module = Path(__file__).resolve().parents[1] / 'src' / 'modules' / 'KnowledgeBasePlanCore.js'
    result = subprocess.run(['node', '-e', "process.stdout.write(JSON.stringify(require(process.argv[1]).limits))", str(module)], text=True, capture_output=True)
    if result.returncode:
        raise PlanError('Cannot read the installed plan-core limits.')
    return json.loads(result.stdout)


def creation_capacity(snapshot):
    limits = native_limits(); count = len(snapshot['nodes'])
    capacity = min(200, limits['nodes'] - count)
    while capacity > 0 and (count + capacity) * (capacity + 1) > limits['projectedNodes']:
        capacity -= 1
    if capacity < 1:
        raise PlanError('Complete snapshot cannot fit one more creation within native node/projection limits.')
    return capacity


def operation_capacity(snapshot):
    limits = native_limits()
    count = len(snapshot['nodes'])
    if count > limits['nodes']:
        raise PlanError('Complete native inventory exceeds the supported node limit; no truncated snapshot is permitted.')
    capacity = min(limits['operations'], limits['projectedNodes'] // max(count, 1) - 1)
    if capacity < 1:
        raise PlanError('Complete snapshot exceeds the projection budget.')
    return capacity


def plan_projection(snapshot, operations, writable=True):
    module = Path(__file__).resolve().parents[1] / 'src' / 'modules' / 'KnowledgeBasePlanCore.js'
    script = "const fs=require('node:fs'),c=require(process.argv[1]),v=JSON.parse(fs.readFileSync(0,'utf8'));let s=v.writable?c.requireWritableSnapshot(v.before):c.validateSnapshot(v.before);for(let i=0;i<v.operations.length;i+=v.capacity){const p=(v.writable?c.prepare:c.inspectPlan)({schema:'mnkb.organization-plan.v1',requestId:'simulation',studySetId:s.studySetId,before:s,operations:v.operations.slice(i,i+v.capacity)});s={...s,...p.after};}process.stdout.write(JSON.stringify(c.projection(s)));"
    payload = {'before': snapshot, 'operations': operations, 'capacity': operation_capacity(snapshot), 'writable': writable}
    result = subprocess.run(['node', '-e', script, str(module)], input=json.dumps(payload, ensure_ascii=False), text=True, capture_output=True)
    if result.returncode:
        raise PlanError('Workflow operation simulation failed: ' + result.stderr[-1500:])
    return json.loads(result.stdout)


def workflow_baseline(workflow, snapshot):
    if snapshot['studySetId'] != workflow['studySetId']:
        raise PlanError('Workflow belongs to another study set.')
    known = {node['id']: node for node in snapshot['nodes']}
    if any(native_id not in known for native_id in workflow['mapping'].values()):
        raise PlanError('Explicit source mapping contains a missing native card.')
    for row in workflow['rows']:
        actual = known[workflow['mapping'][row['id']]]
        expected_parent = workflow['mapping'].get(row['oldParentId']) if row['oldParentId'] else None
        if row['oldParentId'] and row['oldParentId'] not in workflow['mapping']:
            raise PlanError('Every original parent needs an explicit source mapping.')
        if actual['title'] != row['oldTitle'] or actual['parentId'] != expected_parent:
            raise PlanError('Mapped card title or original physical parent does not match the reviewed planning row: ' + row['id'])


def prepare_workflow(planning, scope, profile, snapshot, creation_only=False):
    require_writable_snapshot(snapshot)
    exact_fields(scope, ('schema', 'workflowId', 'studySetId', 'mode', 'planningHash', 'profileHash', 'approvedSourceIds', 'approvedAliases', 'mapping'), ('approvedReviewIds', 'forbiddenNoteIds'))
    if scope['schema'] != 'mnkb.organization-workflow-scope.v1' or scope['mode'] not in ('isolated-projection', 'explicit-scope'):
        raise PlanError('An explicit reviewed workflow scope is required.')
    identifier(scope['workflowId'], 'workflow ID')
    if scope['studySetId'] != snapshot['studySetId'] or scope['planningHash'] != core(planning) or scope['profileHash'] != core(profile):
        raise PlanError('Study set, planning hash or profile hash does not match the reviewed scope.')
    validate_create_profile(profile)
    for key in ('approvedSourceIds', 'approvedAliases', 'approvedReviewIds', 'forbiddenNoteIds'):
        values = scope.get(key, [])
        if not isinstance(values, list) or any(not isinstance(value, str) for value in values) or len(set(values)) != len(values):
            raise PlanError('Workflow scope ID lists must be explicit and distinct.')
        for value in values: identifier(value, key)
    if not isinstance(scope['mapping'], dict):
        raise PlanError('Explicit original-ID to native-ID mapping is required.')
    for original, actual in scope['mapping'].items():
        identifier(original, 'source mapping key'); identifier(actual, 'source mapping target')
    if len(set(scope['mapping'].values())) != len(scope['mapping']):
        raise PlanError('Source mapping must be one-to-one.')
    rows, skipped, business_ids = [], [], set(scope.get('forbiddenNoteIds', []))
    if creation_only:
        exact_fields(planning, ('schema', 'profile', 'nodes'), ('requestId',))
        if planning['schema'] != 'mnkb.create-spec.v1' or planning['profile'] != profile or scope['approvedSourceIds']:
            raise PlanError('Creation-only workflows require an exact creation spec and no source actions.')
        nodes = order_create_nodes(planning['nodes'], profile)
        if set(scope['approvedAliases']) != {node['alias'] for node in nodes}:
            raise PlanError('Creation workflow approval must name every intended alias exactly.')
        business_ids.update(node['alias'] for node in nodes)
    else:
        if planning.get('schemaVersion') != 'mnkb.reorg-plan.v3':
            raise PlanError('Workflow input must be the reviewed v3 planning schema.')
        all_rows = planning.get('mainCardActions', []) + planning.get('legacyCardTriageActions', [])
        by_id = {row['id']: row for row in all_rows}
        if len(by_id) != len(all_rows) or not set(scope['approvedSourceIds']) <= set(by_id):
            raise PlanError('Approved source rows are missing or duplicated.')
        by_alias = {node['id']: node for node in planning['newNodesToCreate']}
        if len(by_alias) != len(planning['newNodesToCreate']) or not set(scope['approvedAliases']) <= set(by_alias):
            raise PlanError('Approved creation aliases are missing or duplicated.')
        business_ids.update(by_id)
        for row in all_rows:
            business_ids.update(value for value in (row.get('oldParentId'), row.get('newParentId'), row.get('proposedParentId')) if value)
        nodes = []
        for alias in scope['approvedAliases']:
            original = by_alias[alias]; parent_id = original['parentId']
            contract = original.get('creationSpec')
            if scope['mode'] == 'explicit-scope' and original.get('approvedForProduction') is not True:
                raise PlanError('Creation candidate is not approved for production: ' + alias)
            if contract is not None:
                role = profile['types'].get(original['type'])
                if (not isinstance(contract, dict) or contract.get('schema') != 'mnkb.node-creation-spec.v1' or not role
                        or contract.get('type') != original['type'] or contract.get('colorIndex') != role['colorIndex']
                        or contract.get('fields') != role['fields'] or contract.get('syncRelations') != profile['syncRelations']
                        or contract.get('indexSources') != profile['indexSources'] or contract.get('contentState') != 'empty'):
                    raise PlanError('Explicit profile differs from the reviewed node creation contract: ' + alias)
            if parent_id in scope['approvedAliases']:
                parent = {'alias': parent_id}
            elif parent_id in scope['mapping']:
                parent = {'noteId': scope['mapping'][parent_id]}
            else:
                raise PlanError('Creation parent has no approved alias or explicit native mapping: ' + parent_id)
            nodes.append({'alias': alias, 'type': original['type'], 'title': original['title'], 'parent': parent, 'contentState': 'empty'})
        nodes = order_create_nodes(nodes, profile) if nodes else []
        reviewed = set(scope.get('approvedReviewIds', []))
        for source_id in scope['approvedSourceIds']:
            original = by_id[source_id]
            row = {key: original[key] for key in ('id', 'oldTitle', 'newTitle', 'oldParentId', 'newParentId', 'actionKind', 'reviewStatus')}
            if source_id not in scope['mapping']:
                raise PlanError('Every approved source row needs an explicit native mapping.')
            changed = row['oldTitle'] != row['newTitle'] or row['oldParentId'] != row['newParentId']
            if row['reviewStatus'].startswith('deferred') or row['actionKind'].startswith('protected_'):
                if changed: raise PlanError('Deferred or protected rows contain effective mutations.')
                skipped.append({'id': source_id, 'reason': row['reviewStatus']})
            if row['reviewStatus'].startswith('pending-') and changed and source_id not in reviewed:
                raise PlanError('Pending source review has not been explicitly approved: ' + source_id)
            for parent_id in (row['oldParentId'], row['newParentId']):
                if parent_id and parent_id not in scope['mapping'] and parent_id not in scope['approvedAliases']:
                    raise PlanError('Source parent has no explicit native mapping or approved alias: ' + parent_id)
            rows.append(row)
    if scope['mode'] == 'isolated-projection' and (set(scope['mapping'].values()) & business_ids
            or {node['parent']['noteId'] for node in nodes if node['parent'] and 'noteId' in node['parent']} & business_ids):
        raise PlanError('Isolated projection may never target an original planning ID.')
    workflow = {'schema': 'mnkb.organization-workflow.v1', 'workflowId': scope['workflowId'], 'studySetId': scope['studySetId'],
                'kind': 'creation-only' if creation_only else 'reorganization', 'mode': scope['mode'],
                'planningHash': scope['planningHash'], 'profileHash': scope['profileHash'], 'scopeHash': core(scope),
                'beforeRevision': snapshot['revision'], 'beforeNodeCount': len(snapshot['nodes']),
                'profile': profile, 'createNodes': nodes, 'rows': rows, 'mapping': scope['mapping'],
                'forbiddenNoteIds': sorted(business_ids) if scope['mode'] == 'isolated-projection' else [], 'skipped': skipped}
    workflow_baseline(workflow, snapshot)
    workflow['workflowHash'] = core(workflow)
    return workflow


def validate_workflow(workflow):
    exact_fields(workflow, ('schema', 'workflowId', 'studySetId', 'kind', 'mode', 'planningHash', 'profileHash', 'scopeHash', 'beforeRevision', 'beforeNodeCount', 'profile', 'createNodes', 'rows', 'mapping', 'forbiddenNoteIds', 'skipped', 'workflowHash'))
    raw = {key: value for key, value in workflow.items() if key != 'workflowHash'}
    if workflow['schema'] != 'mnkb.organization-workflow.v1' or core(raw) != workflow['workflowHash'] or core(workflow['profile']) != workflow['profileHash']:
        raise PlanError('Workflow content or profile binding changed.')
    identifier(workflow['workflowId'], 'workflow ID'); identifier(workflow['studySetId'], 'workflow study set')
    validate_create_profile(workflow['profile'])
    if workflow['createNodes'] != (order_create_nodes(workflow['createNodes'], workflow['profile']) if workflow['createNodes'] else []):
        raise PlanError('Workflow creation aliases must remain in reviewed dependency order.')
    return workflow


def resolved_operations(workflow, snapshot, aliases):
    mapping = {**workflow['mapping'], **aliases}
    known = {node['id']: node for node in snapshot['nodes']}
    parents = {node['id']: node['parentId'] for node in snapshot['nodes']}
    moves, renames = [], []
    for row in workflow['rows']:
        if row['reviewStatus'].startswith('deferred') or row['actionKind'].startswith('protected_'):
            continue
        if row['oldParentId'] != row['newParentId']:
            if not row['newParentId'] or row['newParentId'] not in mapping:
                raise PlanError('Moving to an unresolved or top-level empty target is unsupported.')
            moves.append({'op': 'move', 'noteId': mapping[row['id']], 'targetParentId': mapping[row['newParentId']]})
        if row['oldTitle'] != row['newTitle']:
            renames.append({'op': 'rename', 'noteId': mapping[row['id']], 'title': row['newTitle']})
    ordered = []
    while moves:
        progress = False
        for move in moves[:]:
            if move['noteId'] not in known or move['targetParentId'] not in known:
                raise PlanError('Workflow operation references a missing native card.')
            current, seen = move['targetParentId'], set()
            while current and current not in seen and current != move['noteId']:
                seen.add(current); current = parents.get(current)
            if current == move['noteId']:
                continue
            ordered.append(move); parents[move['noteId']] = move['targetParentId']; moves.remove(move); progress = True
        if not progress:
            raise PlanError('Reviewed moves cannot be ordered without creating an intermediate cycle.')
    return ordered + renames


def virtual_creation_snapshot(workflow, snapshot):
    value = json.loads(json.dumps(snapshot))
    aliases = {node['alias']: 'sim-' + hashlib.sha256(node['alias'].encode()).hexdigest()[:32] for node in workflow['createNodes']}
    by_id = {node['id']: node for node in value['nodes']}
    digests = core(workflow['createNodes'], 'hashes') if workflow['createNodes'] else []
    for node, digest in zip(workflow['createNodes'], digests):
        actual = aliases[node['alias']]
        if actual in by_id: raise PlanError('Simulation identity collision.')
        parent = node['parent']; parent_id = None if parent is None else parent.get('noteId') or aliases[parent['alias']]
        record = {'id': actual, 'title': node['title'], 'parentId': parent_id, 'children': [], 'contentDigest': digest}
        value['nodes'].append(record); by_id[actual] = record; value['archive'][actual] = {'simulation': True}
        if parent_id:
            if parent_id not in by_id: raise PlanError('Unresolved simulation parent.')
            by_id[parent_id]['children'].append(actual)
        else:
            value['roots'].append(actual)
    if value['schema'] == 'mnkb.organization-snapshot.v2': value['roots'].sort()
    return value, aliases


def workflow_dry_run(workflow, snapshot):
    require_writable_snapshot(snapshot)
    validate_workflow(workflow)
    if snapshot['revision'] != workflow['beforeRevision']:
        raise PlanError('Workflow baseline changed; prepare a fresh reviewed workflow.')
    workflow_baseline(workflow, snapshot)
    virtual, aliases = virtual_creation_snapshot(workflow, snapshot)
    operations = resolved_operations(workflow, virtual, aliases)
    after = plan_projection(virtual, operations)
    capacity = operation_capacity(virtual)
    simulated_count = len(snapshot['nodes']); creation_batches = []
    while simulated_count < len(snapshot['nodes']) + len(aliases):
        capacity_create = creation_capacity({'nodes': range(simulated_count)})
        size = min(capacity_create, len(snapshot['nodes']) + len(aliases) - simulated_count)
        creation_batches.append(size); simulated_count += size
    return {'schema': 'mnkb.organization-workflow-preview.v1', 'workflowId': workflow['workflowId'], 'workflowHash': workflow['workflowHash'],
            'studySetId': workflow['studySetId'], 'simulationOnly': True, 'nativeMutationsSent': False,
            'createdAliases': len(aliases), 'creationBatches': len(creation_batches), 'creationBatchSizesByNodeBudget': creation_batches, 'creationSizeEstimate': 'byte limit may split these batches further', 'operations': len(operations),
            'moveOperations': sum(op['op'] == 'move' for op in operations), 'renameOperations': sum(op['op'] == 'rename' for op in operations),
            'maximumOperationsPerBatch': capacity, 'minimumOperationBatches': math.ceil(len(operations) / capacity),
            'finalProjectionHash': core(after), 'skippedRows': workflow['skipped']}


def workflow_stage_id(workflow, kind, start):
    return 'wf-' + workflow['workflowHash'][:24] + '-' + kind + '-' + str(start)


def workflow_projection(snapshot):
    return {**({'schema': snapshot['schema']} if snapshot['schema'] == 'mnkb.organization-snapshot.v2' else {}), 'studySetId': snapshot['studySetId'], 'roots': snapshot['roots'], 'nodes': sorted(snapshot['nodes'], key=lambda node: node['id'])}


def workflow_stage_plan(workflow, state, snapshot):
    if state['createdCount'] < len(workflow['createNodes']):
        start = state['createdCount']; selected = workflow['createNodes'][start:start + creation_capacity(snapshot)]
        while selected:
            current_aliases = {node['alias'] for node in selected}; nodes = []
            for original in selected:
                node = json.loads(json.dumps(original)); parent = node['parent']
                if parent and 'alias' in parent and parent['alias'] not in current_aliases:
                    if parent['alias'] not in state['aliases']: raise PlanError('An earlier creation dependency has no confirmed UUID.')
                    node['parent'] = {'noteId': state['aliases'][parent['alias']]}
                nodes.append(node)
            try:
                plan = make_create_plan({'schema': 'mnkb.create-spec.v1', 'requestId': workflow_stage_id(workflow, 'create', start),
                    'profile': workflow['profile'], 'nodes': nodes}, snapshot)
                return 'create', start, plan
            except PlanError as error:
                if '20 MiB' not in str(error) or len(selected) == 1: raise
                selected = selected[:max(1, len(selected) // 2)]
    start = state['operationCount']; selected = state['operations'][start:start + operation_capacity(snapshot)]
    while selected:
        plan = {'schema': 'mnkb.organization-plan.v1', 'requestId': workflow_stage_id(workflow, 'change', start),
                'studySetId': workflow['studySetId'], 'before': snapshot, 'operations': selected}
        if len(json.dumps(plan, ensure_ascii=False).encode()) <= MAX_BYTES:
            core(plan, 'plan'); return 'change', start, plan
        if len(selected) == 1: raise PlanError('Fresh complete before-snapshot plus one operation exceeds 20 MiB.')
        selected = selected[:max(1, len(selected) // 2)]
    return None


def workflow_validate_state(workflow, state, client, files):
    if (state.get('schema') != 'mnkb.organization-workflow-state.v1' or state.get('workflowHash') != workflow['workflowHash']
            or state.get('profileHash') != workflow['profileHash'] or state.get('studySetId') != client.study
            or state.get('dataDirectory') != str(client.directory.resolve()) or state.get('workflowId') != workflow['workflowId']):
        raise PlanError('Workflow state is bound to another workflow, profile, database or study set.')
    created, operations = state.get('createdCount'), state.get('operationCount')
    if (type(created) is not int or not 0 <= created <= len(workflow['createNodes']) or type(operations) is not int
            or not 0 <= operations <= len(state.get('operations') or []) or not isinstance(state.get('aliases'), dict)
            or set(state['aliases']) != {node['alias'] for node in workflow['createNodes'][:created]}
            or len(set(state['aliases'].values())) != len(state['aliases'])):
        raise PlanError('Workflow progress or alias mapping is inconsistent.')
    if state['operations'] is not None:
        baseline = load(files / 'operation-baseline.json')
        if baseline.get('revision') != state.get('operationBaselineRevision') or core(resolved_operations(workflow, baseline, state['aliases'])) != core(state['operations']):
            raise PlanError('Persisted operations no longer match the reviewed workflow and alias map.')
        if core(plan_projection(baseline, state['operations'], writable=False)) != state.get('finalProjectionHash'):
            raise PlanError('Persisted final projection no longer matches the reviewed workflow.')
    if set(state['aliases'].values()) & set(workflow['forbiddenNoteIds']):
        raise PlanError('Isolated workflow alias map contains an original planning UUID.')
    rebuilt_aliases = {}
    prior_revision = workflow['beforeRevision']
    next_created, next_operation = 0, 0
    for stage in state.get('stages', []) + ([state['active']] if state.get('active') else []):
        identifier(stage['requestId'], 'stage request ID')
        expected_file = stage['requestId'] + '.plan.json'
        plan = load(files / expected_file)
        if stage.get('planFile') != expected_file or core(plan) != stage.get('planHash'):
            raise PlanError('A persisted workflow stage plan changed.')
        if plan.get('studySetId') != workflow['studySetId'] or plan['before']['revision'] != prior_revision:
            raise PlanError('Workflow stage baseline chain changed.')
        if stage.get('kind') not in ('create', 'change') or stage['requestId'] != workflow_stage_id(workflow, stage['kind'], stage['start']):
            raise PlanError('Workflow stage identity or kind changed.')
        if type(stage.get('count')) is not int or stage['count'] < 1:
            raise PlanError('Invalid workflow stage count.')
        if stage['kind'] == 'create':
            original_nodes = workflow['createNodes'][next_created:next_created + stage['count']]
            if stage['start'] != next_created or len(original_nodes) != stage['count'] or plan.get('profile') != workflow['profile']:
                raise PlanError('Creation stage no longer matches the approved profile or dependency slice.')
            chunk_aliases = {node['alias'] for node in original_nodes}; expected_nodes = []
            for original in original_nodes:
                node = json.loads(json.dumps(original)); parent = node['parent']
                if parent and 'alias' in parent and parent['alias'] not in chunk_aliases:
                    if parent['alias'] not in rebuilt_aliases: raise PlanError('Creation stage depends on an unconfirmed earlier alias.')
                    node['parent'] = {'noteId': rebuilt_aliases[parent['alias']]}
                expected_nodes.append(node)
            # Resolving parents from an earlier batch makes additional nodes ready.
            # make_create_plan applies this same stable topological order again.
            expected_nodes = order_create_nodes(expected_nodes, workflow['profile'])
            if plan.get('nodes') != expected_nodes or stage['count'] > creation_capacity(plan['before']):
                raise PlanError('Creation stage differs from its reviewed aliases or capacity.')
        else:
            if next_created != len(workflow['createNodes']) or stage['start'] != next_operation or plan.get('operations') != state['operations'][next_operation:next_operation + stage['count']]:
                raise PlanError('Change stage differs from the reviewed ordered operation slice.')
        if stage in state['stages']:
            result_file = stage['requestId'] + '.result.json'
            if stage.get('receiptFile') != result_file:
                raise PlanError('Completed workflow receipt path changed.')
            result = load(files / result_file); receipt = result.get('result')
            schema = 'mnkb.create-receipt.v1' if stage['kind'] == 'create' else 'mnkb.organization-receipt.v1'
            if (not isinstance(receipt, dict) or receipt.get('schema') != schema or receipt.get('requestId') != stage['requestId']
                    or receipt.get('studySetId') != workflow['studySetId'] or receipt.get('planHash') != stage['planHash']
                    or receipt.get('status') != 'complete' or receipt.get('index', {}).get('status') != 'complete'
                    or receipt.get('afterRevision') != stage.get('afterRevision')):
                raise PlanError('Completed workflow receipt identity or completion changed.')
            after_file = files / (stage['requestId'] + '.after.json')
            if not after_file.exists():
                namespace = 'creations' if stage['kind'] == 'create' else 'receipts'
                expected_native = (client.directory / namespace / (stage['requestId'] + '.after.json')).resolve()
                if not receipt.get('afterPath') or Path(receipt['afterPath']).resolve() != expected_native:
                    raise PlanError('Completed stage has no bound native after-snapshot.')
                after_file = expected_native
            after = load(after_file)
            core(plan['before'], 'snapshot'); core(after, 'snapshot')
            if after.get('schema') != plan['before'].get('schema'):
                raise PlanError('Completed stage has mixed snapshot versions; no reinterpretation is permitted.')
            if after.get('revision') != stage['afterRevision'] or (stage.get('afterSnapshotHash') and core(after) != stage['afterSnapshotHash']):
                raise PlanError('Completed stage after-snapshot changed.')
            if stage['kind'] == 'create':
                artifact = alias_artifact(plan, receipt); verify_created_aliases(plan, artifact['aliases'], after)
                if set(artifact['aliases']) & set(rebuilt_aliases) or set(artifact['aliases'].values()) & set(rebuilt_aliases.values()):
                    raise PlanError('Completed creation stages contain duplicate alias identities.')
                rebuilt_aliases.update(artifact['aliases'])
            elif plan['operations'] != state['operations'][stage['start']:stage['start'] + stage['count']]:
                raise PlanError('Completed change stage differs from reviewed operation order.')
            prior_revision = stage['afterRevision']
            if stage['kind'] == 'create': next_created += stage['count']
            else: next_operation += stage['count']
    if rebuilt_aliases != state['aliases']:
        raise PlanError('Workflow alias mapping differs from completed native creation receipts.')
    if state.get('aliasFile'):
        expected_alias_file = files / 'aliases.json'
        if Path(state['aliasFile']).resolve() != expected_alias_file.resolve():
            raise PlanError('Workflow alias artifact path changed.')
        stored_aliases = load(expected_alias_file)
        if stored_aliases.get('workflowHash') != workflow['workflowHash'] or stored_aliases.get('sourceMapping') != workflow['mapping']:
            raise PlanError('Persisted alias artifact belongs to another reviewed workflow.')
        # The derived export can be one atomic write ahead of state after a crash. It is never used for native targets.
        if stored_aliases.get('aliases') != rebuilt_aliases and not state.get('active'):
            raise PlanError('Persisted alias artifact differs from completed native receipts.')
    if sum(stage['count'] for stage in state['stages'] if stage['kind'] == 'create') != created or sum(stage['count'] for stage in state['stages'] if stage['kind'] == 'change') != operations:
        raise PlanError('Workflow stage totals do not match progress.')


def workflow_write_aliases(workflow, state, files):
    artifact = {'schema': 'mnkb.workflow-alias-map.v1', 'workflowId': workflow['workflowId'], 'workflowHash': workflow['workflowHash'],
                'studySetId': workflow['studySetId'], 'profileHash': workflow['profileHash'], 'aliases': state['aliases'],
                'sourceMapping': workflow['mapping'], 'mapping': {**workflow['mapping'], **state['aliases']}}
    path = files / 'aliases.json'
    replace_saved(path, artifact) if path.exists() else save(path, artifact)
    return str(path)


def workflow_reconcile(client, workflow, state, files, persist):
    active = state['active']; plan = load(files / active['planFile'])
    require_writable_snapshot(plan['before'])
    action = 'createStatus' if active['kind'] == 'create' else 'status'
    result = client.send(action, receipt_id=active['requestId'])
    receipt = result.get('result')
    if not isinstance(receipt, dict):
        state['phase'] = 'unknown' if active.get('dispatched') else 'prepared'
        state['error'] = result.get('error') or 'Native stage receipt is not confirmed; no mutation was resent.'
        persist(); return False
    if receipt.get('planHash') != active['planHash']:
        raise PlanError('Native workflow stage receipt belongs to another plan.')
    if receipt.get('status') != 'complete':
        state['phase'] = 'unknown' if receipt.get('status') in ('running', 'uncertain') else 'failed'
        state['error'] = receipt.get('error') or 'Native stage is not complete.'
        persist(); return False
    if receipt.get('status') != 'complete' or receipt.get('index', {}).get('status') != 'complete':
        state['phase'] = 'needs-index'; state['error'] = (receipt.get('index', {}).get('error') or 'Card stage completed; index completion is not confirmed.') + ' No index retry was sent; use the explicit retry-index or create-retry-index command after inspection.'
        persist(); return False
    after = client.export()
    if receipt.get('afterRevision') != after['revision']:
        raise PlanError('Current native state differs from the completed stage receipt.')
    if active['kind'] == 'create':
        artifact = alias_artifact(plan, receipt); verify_created_aliases(plan, artifact['aliases'], after)
        if set(artifact['aliases']) & set(state['aliases']): raise PlanError('A creation alias was assigned by two stages.')
        if set(artifact['aliases'].values()) & (set(state['aliases'].values()) | set(workflow['forbiddenNoteIds'])):
            raise PlanError('A created UUID overlaps another alias or an original planning ID.')
        state['aliases'].update(artifact['aliases']); state['createdCount'] += active['count']
    else:
        if core(workflow_projection(after)) != active['expectedProjectionHash']:
            raise PlanError('Completed native stage differs from the prepared operation projection.')
        state['operationCount'] += active['count']
    result_file = files / (active['requestId'] + '.result.json')
    replace_saved(result_file, result) if result_file.exists() else save(result_file, result)
    after_file = files / (active['requestId'] + '.after.json')
    replace_saved(after_file, after) if after_file.exists() else save(after_file, after)
    state['stages'].append({**active, 'afterRevision': after['revision'], 'afterSnapshotHash': core(after), 'receiptFile': result_file.name})
    state['lastRevision'] = after['revision']; state['active'] = None; state['phase'] = 'ready'
    state.pop('error', None); state['aliasFile'] = workflow_write_aliases(workflow, state, files); persist()
    # Only this freshly exported and receipt-matched snapshot may be reused by
    # the next local planning iteration. It is never a substitute for host guards.
    return after


def workflow_submit_active(client, workflow, state, files, persist):
    active = state['active']; plan = load(files / active['planFile'])
    require_writable_snapshot(plan['before'])
    if (core(plan) != active['planHash'] or plan.get('requestId') != active['requestId']
            or plan.get('studySetId') != workflow['studySetId'] or plan['before']['revision'] != state['lastRevision']):
        raise PlanError('Prepared native stage plan binding changed before submission.')
    # Host preview/apply still reread and strictly compare the full before state.
    # Repeating an SDK export here adds cost without strengthening that guard.
    # A missing receipt is expected for a prepared, never-dispatched stage.
    state.pop('error', None); persist()
    if active['kind'] == 'create':
        def checkpoint(result):
            result_file = files / (plan['requestId'] + '.transport.json')
            replace_saved(result_file, result) if result_file.exists() else save(result_file, result)
            if result.get('schema') == 'mnkb.create-submission.v1' or result.get('action') == 'createApply': active['dispatched'] = True
            state['phase'] = 'stage-reported-' + result['state'] if result.get('state') in ('complete', 'failed') else 'unknown'
            persist()
        execute_create_plan(client, plan, checkpoint, state['recoverySnapshotId'])
    else:
        validation = client.send('preview', plan=plan)
        if validation.get('state') != 'complete':
            state['phase'] = 'failed'; state['error'] = validation.get('error'); persist(); return False
        active['dispatched'] = True; state['phase'] = 'unknown'; persist()
        try:
            result = client.send('apply', plan=plan, recovery=state['recoverySnapshotId'])
            result_file = files / (plan['requestId'] + '.transport.json')
            replace_saved(result_file, result) if result_file.exists() else save(result_file, result)
        except (OSError, ValueError, PlanError) as error:
            state['error'] = str(error); persist(); return False
    return workflow_reconcile(client, workflow, state, files, persist)


def run_workflow(client, workflow, state_path, allow_writes):
    validate_workflow(workflow)
    if client.study != workflow['studySetId']: raise PlanError('Open the explicitly scoped workflow study set.')
    state_path = Path(state_path); files = state_path.with_name(state_path.name + '.files')
    if state_path.exists():
        if allow_writes: require_writable_snapshot(load(files / 'initial-snapshot.json'))
        state = load(state_path)
        workflow_validate_state(workflow, state, client, files)
    else:
        if not allow_writes: raise PlanError('Workflow state does not exist.')
        if files.exists(): raise PlanError('Workflow artifacts already exist without state; no submission was made.')
        before = client.export()
        workflow_dry_run(workflow, before)
        state = {'schema': 'mnkb.organization-workflow-state.v1', 'workflowId': workflow['workflowId'], 'workflowHash': workflow['workflowHash'],
            'profileHash': workflow['profileHash'], 'studySetId': client.study, 'dataDirectory': str(client.directory.resolve()),
            'phase': 'ready', 'createdCount': 0, 'operationCount': 0, 'operations': None, 'aliases': {}, 'stages': [], 'active': None,
            'lastRevision': before['revision'], 'recoverySnapshotId': None}
        save(state_path, state); files.mkdir(); save(files / 'initial-snapshot.json', before); save(files / 'workflow.json', workflow)
    def persist(): replace_saved(state_path, state)
    capture = state.get('indexCapture')
    if capture and (capture.get('schema') != 'mnkb.index-capture.v1' or capture.get('requestId') != workflow['workflowId']
            or capture.get('bindingHash') != workflow['workflowHash'] or capture.get('studySetId') != workflow['studySetId']
            or capture.get('beforeRevision') != workflow['beforeRevision']
            or Path(capture.get('storageDirectory', '')).resolve() != client.directory.resolve()):
        raise PlanError('Persisted index capture is bound to another workflow baseline.')
    if allow_writes and not capture and (state['createdCount'] or state['operationCount'] or state.get('active')):
        raise PlanError('Workflow began without a bound index capture; no further card or index mutation sent.')
    if state['phase'] == 'complete' and not state.get('active'):
        if not state.get('finalRevision') or not state.get('finalProjectionHash'):
            raise PlanError('Workflow completion marker has no final native verification.')
        current = client.export()
        if current['revision'] != state['finalRevision'] or core(workflow_projection(current)) != state['finalProjectionHash']:
            raise PlanError('Completed workflow native state changed; replay will not repair or recreate cards.')
        return {**state, 'replayed': True}
    verified_after = None
    if state.get('active'):
        verified_after = workflow_reconcile(client, workflow, state, files, persist)
        if not verified_after:
            if not allow_writes or state['active'].get('dispatched'): return state
            verified_after = workflow_submit_active(client, workflow, state, files, persist)
            if not verified_after: return state
    if not allow_writes: return state
    if not state.get('indexCapture'):
        if state['createdCount'] or state['operationCount'] or state.get('active') or state['lastRevision'] != workflow['beforeRevision']:
            raise PlanError('Workflow began without a bound index capture; no synthetic recovery baseline will be created.')
        captured = client.send('indexCapture', receipt_id=workflow['workflowId'], binding_hash=workflow['workflowHash'])
        capture = captured.get('result') or {}
        if (captured.get('state') != 'complete' or capture.get('status') != 'complete'
                or capture.get('beforeRevision') != workflow['beforeRevision']
                or Path(capture.get('storageDirectory', '')).resolve() != client.directory.resolve()
                or not re.fullmatch(r'[a-f0-9]{64}', str(capture.get('captureHash', '')))):
            raise PlanError('Workflow index recovery baseline was not verified; no card mutation sent.')
        state['indexCapture'] = capture; persist()
    if not state['recoverySnapshotId']:
        state['recoverySnapshotId'] = client.recovery_point({'requestId': workflow['workflowId']}); persist()
    else:
        versions = client.bridge.call('/study-sets/' + client.study + '/snapshots').get('items', [])
        if not any(row.get('snapshotId') == state['recoverySnapshotId'] and row.get('restorable') is True for row in versions):
            raise PlanError('Original workflow recovery point is no longer verified; no further mutation sent.')
    while True:
        current = verified_after if verified_after is not None else client.export()
        verified_after = None
        if current['revision'] != state['lastRevision']:
            raise PlanError('Native cards changed outside the journaled workflow stage.')
        if state['createdCount'] == len(workflow['createNodes']) and state['operations'] is None:
            state['operations'] = resolved_operations(workflow, current, state['aliases'])
            save(files / 'operation-baseline.json', current); state['operationBaselineRevision'] = current['revision']
            state['finalProjectionHash'] = core(plan_projection(current, state['operations'])); persist()
        if state['createdCount'] == len(workflow['createNodes']) and state['operationCount'] == len(state['operations'] or []):
            if core(workflow_projection(current)) != state['finalProjectionHash']:
                raise PlanError('Workflow final projection was not reached.')
            state['phase'] = 'complete'; state['finalRevision'] = current['revision']; persist(); return state
        kind, start, plan = workflow_stage_plan(workflow, state, current)
        plan_file = files / (plan['requestId'] + '.plan.json'); save(plan_file, plan)
        active = {'kind': kind, 'start': start, 'count': len(plan['nodes'] if kind == 'create' else plan['operations']),
                  'requestId': plan['requestId'], 'planFile': plan_file.name, 'planHash': core(plan), 'dispatched': False}
        if kind == 'change': active['expectedProjectionHash'] = core(plan_projection(current, plan['operations']))
        state['active'] = active; state['phase'] = 'prepared'; persist()
        verified_after = workflow_submit_active(client, workflow, state, files, persist)
        if not verified_after: return state


def workflow_reconcile_index(client, workflow, state_path, recovery_result):
    """Resume only index work after an explicitly verified native restore."""
    validate_workflow(workflow)
    state_path = Path(state_path); state = load(state_path)
    files = state_path.with_name(state_path.name + '.files')
    require_writable_snapshot(load(files / 'initial-snapshot.json'))
    workflow_validate_state(workflow, state, client, files)
    capture = state.get('indexCapture') or {}
    if (capture.get('schema') != 'mnkb.index-capture.v1' or capture.get('requestId') != workflow['workflowId']
            or capture.get('bindingHash') != workflow['workflowHash'] or capture.get('studySetId') != workflow['studySetId']
            or capture.get('beforeRevision') != workflow['beforeRevision']):
        raise PlanError('Workflow has no bound pre-mutation index capture.')
    native = recovery_result.get('nativeResult') or {}
    if (recovery_result.get('schema') != 'mnkb.organization-recovery-result.v1' or recovery_result.get('state') != 'complete'
            or recovery_result.get('restoreSent') is not True or recovery_result.get('requestId') != workflow['workflowId']
            or recovery_result.get('studySetId') != workflow['studySetId'] or recovery_result.get('workflowHash') != workflow['workflowHash']
            or recovery_result.get('indexCaptureHash') != capture.get('captureHash')
            or recovery_result.get('recoverySnapshotId') != state.get('recoverySnapshotId')
            or native.get('restored') is not True or native.get('topicid') != workflow['studySetId']
            or native.get('snapshotId') != state.get('recoverySnapshotId')):
        raise PlanError('Index recovery requires the completed native restore receipt for this exact workflow and version.')
    creation_ids = [stage['requestId'] for stage in state['stages'] if stage['kind'] == 'create']
    if state.get('active') and state['active']['kind'] == 'create' and state['active'].get('dispatched'):
        creation_ids.append(state['active']['requestId'])
    evidence = {'schema': 'mnkb.workflow-index-recovery.v1', 'workflowId': workflow['workflowId'], 'workflowHash': workflow['workflowHash'],
        'studySetId': workflow['studySetId'], 'recoverySnapshotId': state['recoverySnapshotId'], 'nativeRecoveryHash': core(recovery_result),
        'creationReceiptIds': creation_ids, 'status': 'unknown', 'nativeRestoreResent': False, 'cardsCreated': False}
    previous = state.get('indexRecovery')
    if previous and any(previous.get(k) != evidence[k] for k in ('workflowHash', 'nativeRecoveryHash', 'creationReceiptIds', 'recoverySnapshotId')):
        raise PlanError('Persisted index recovery belongs to different native restoration evidence.')
    state['indexRecovery'] = evidence; replace_saved(state_path, state)
    try:
        result = client.send('indexReconcile', receipt_id=workflow['workflowId'], binding_hash=workflow['workflowHash'], creation_receipt_ids=creation_ids)
        payload = result.get('result') or {}
        evidence['result'] = result
        if payload and (payload.get('captureHash') != capture['captureHash'] or payload.get('creationReceiptIds') != creation_ids):
            evidence['status'] = 'failed'
            raise PlanError('Index reconciliation receipt does not match the captured baseline and creation stages.')
        evidence['status'] = payload.get('status', 'failed') if result.get('state') == 'complete' else 'failed'
    except (OSError, ValueError, PlanError) as error:
        evidence['error'] = str(error)
    state['indexRecovery'] = evidence; replace_saved(state_path, state)
    return evidence



def creation_command(client, snapshot, args):
    if args.action == 'create-prepare':
        plan = make_create_plan(load(args.spec), snapshot)
        result = client.send('createPreview', plan=plan)
        save(args.output, plan if result['state'] == 'complete' else result)
    elif args.action in ('create-status', 'create-retry-index'):
        result = client.send('createStatus' if args.action == 'create-status' else 'createRetryIndex', receipt_id=identifier(args.request_id, 'creation request ID'))
        save(args.output, result)
    else:
        plan = validate_create_plan(load(args.plan))
        if plan['studySetId'] != client.study:
            raise PlanError('Creation plan belongs to another study set.')
        if args.action == 'create-preview':
            result = client.send('createPreview', plan=plan)
            save(args.output, result)
        else:
            previous_aliases = load(args.aliases) if Path(args.aliases).exists() else None
            if previous_aliases and (previous_aliases.get('schema') != 'mnkb.alias-map.v1' or previous_aliases.get('planHash') != core(plan)):
                raise PlanError('Existing alias evidence belongs to another plan.')
            def checkpoint(value):
                replace_saved(args.output, value) if Path(args.output).exists() else save(args.output, value)
            result = execute_create_plan(client, plan, checkpoint)
            receipt = result.get('result')
            if isinstance(receipt, dict) and receipt.get('status') == 'complete':
                artifact = alias_artifact(plan, receipt)
                verify_created_aliases(plan, artifact['aliases'], client.export())
                if previous_aliases:
                    if previous_aliases != artifact: raise PlanError('Persisted alias evidence changed.')
                else:
                    save(args.aliases, artifact)
    print(json.dumps({'action': args.action, 'state': result.get('state'), 'output': args.output,
        'requestId': result.get('result', {}).get('requestId') if isinstance(result.get('result'), dict) else result.get('requestId')}, ensure_ascii=False))
    payload = result.get('result') if isinstance(result.get('result'), dict) else {}
    return 0 if result.get('state') == 'complete' and payload.get('index', {}).get('status') != 'failed' else 2


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', help='Explicit database data/mnkb-organization directory when discovery is ambiguous')
    parser.add_argument('--timeout', type=float, default=60)
    sub = parser.add_subparsers(dest='action', required=True)
    export = sub.add_parser('export'); export.add_argument('--output', required=True)
    prepare = sub.add_parser('prepare'); prepare.add_argument('--changes', required=True); prepare.add_argument('--output', required=True)
    for action in ('preview', 'apply'):
        item = sub.add_parser(action); item.add_argument('plan'); item.add_argument('--output')
        if action == 'apply': item.add_argument('--confirm', action='store_true', required=True)
    for action in ('status', 'retry-index'):
        item = sub.add_parser(action); item.add_argument('request_id'); item.add_argument('--output')
        if action == 'retry-index': item.add_argument('--confirm', action='store_true', required=True)
    recovery = sub.add_parser('recover'); recovery.add_argument('receipt'); recovery.add_argument('--confirm', action='store_true', required=True); recovery.add_argument('--output', required=True)
    create_prepare = sub.add_parser('create-prepare'); create_prepare.add_argument('--spec', required=True); create_prepare.add_argument('--output', required=True)
    create_preview = sub.add_parser('create-preview'); create_preview.add_argument('plan'); create_preview.add_argument('--output')
    create_apply = sub.add_parser('create-apply'); create_apply.add_argument('plan'); create_apply.add_argument('--confirm', action='store_true', required=True); create_apply.add_argument('--output', required=True); create_apply.add_argument('--aliases', required=True)
    create_status = sub.add_parser('create-status'); create_status.add_argument('request_id'); create_status.add_argument('--output')
    create_retry = sub.add_parser('create-retry-index'); create_retry.add_argument('request_id'); create_retry.add_argument('--confirm', action='store_true', required=True); create_retry.add_argument('--output')
    workflow_prepare = sub.add_parser('workflow-prepare')
    workflow_input = workflow_prepare.add_mutually_exclusive_group(required=True)
    workflow_input.add_argument('--planning'); workflow_input.add_argument('--creation-spec')
    workflow_prepare.add_argument('--scope', required=True); workflow_prepare.add_argument('--profile'); workflow_prepare.add_argument('--output', required=True)
    workflow_preview = sub.add_parser('workflow-dry-run'); workflow_preview.add_argument('workflow'); workflow_preview.add_argument('--output')
    for action in ('workflow-apply', 'workflow-status'):
        item = sub.add_parser(action); item.add_argument('workflow'); item.add_argument('--state', required=True)
        if action == 'workflow-apply': item.add_argument('--confirm', action='store_true', required=True)
    reconcile_index = sub.add_parser('workflow-reconcile-index'); reconcile_index.add_argument('workflow'); reconcile_index.add_argument('--state', required=True); reconcile_index.add_argument('--recovery-result', required=True); reconcile_index.add_argument('--confirm', action='store_true', required=True); reconcile_index.add_argument('--output')
    args = parser.parse_args(argv)
    if not math.isfinite(args.timeout) or args.timeout <= 0 or args.timeout > 7200:
        raise PlanError('Timeout must be finite, greater than zero and at most 7200 seconds.')
    if getattr(args, 'output', None) and Path(args.output).exists():
        raise PlanError('Output already exists; choose a new file.')
    if args.action == 'recover':
        result = recover(Bridge(), args.receipt, args.output, args.timeout, args.data_dir)
        summary = {key: result.get(key) for key in ('state', 'requestId', 'studySetId', 'recoverySnapshotId', 'restoreSent', 'indexStatus', 'nativeOnly', 'error')}
        summary.update(action='recover', output=args.output)
        print(json.dumps(summary, ensure_ascii=False))
        return 0 if result['state'] == 'complete' else 2
    client = Client(Bridge(), args.data_dir, args.timeout)
    snapshot = client.export()
    with client.lock():
        if args.action.startswith('workflow-'):
            if args.action == 'workflow-prepare':
                planning = load(args.creation_spec or args.planning)
                if not args.creation_spec and not args.profile: raise PlanError('Reorganization workflow requires an explicit creation profile.')
                profile = planning['profile'] if args.creation_spec else load(args.profile)
                workflow = prepare_workflow(planning, load(args.scope), profile, snapshot, bool(args.creation_spec))
                preview = workflow_dry_run(workflow, snapshot); save(args.output, workflow)
                summary = {key: value for key, value in preview.items() if key != 'skippedRows'}
                summary['skippedRowsCount'] = len(preview['skippedRows'])
                print(json.dumps(summary, ensure_ascii=False)); return 0
            workflow = validate_workflow(load(args.workflow))
            if args.action == 'workflow-reconcile-index':
                result = workflow_reconcile_index(client, workflow, args.state, load(args.recovery_result)); save(args.output, result)
                print(json.dumps({key: result.get(key) for key in ('workflowId', 'status', 'nativeRestoreResent', 'cardsCreated', 'error')}, ensure_ascii=False))
                return 0 if result.get('status') == 'complete' else 2
            if args.action == 'workflow-dry-run':
                result = workflow_dry_run(workflow, snapshot); save(args.output, result)
            else:
                result = run_workflow(client, workflow, args.state, args.action == 'workflow-apply')
            summary = {key: result.get(key) for key in ('schema', 'workflowId', 'phase', 'createdCount', 'operationCount', 'aliasFile', 'error', 'replayed', 'createdAliases')}
            if type(result.get('operations')) is int: summary['operations'] = result['operations']
            print(json.dumps(summary, ensure_ascii=False))
            return 0 if args.action == 'workflow-dry-run' or result.get('phase') == 'complete' else 2
        if args.action.startswith('create-'):
            return creation_command(client, snapshot, args)
        if args.action == 'export':
            result = snapshot
        elif args.action == 'prepare':
            changes = load(args.changes)
            if isinstance(changes, list): changes = {'operations': changes}
            if not isinstance(changes, dict) or set(changes) - {'operations', 'requestId'}:
                raise PlanError('Changes must contain operations and an optional requestId.')
            result = {'schema': 'mnkb.organization-plan.v1', 'requestId': changes['requestId'] if 'requestId' in changes else 'plan-' + uuid.uuid4().hex,
                      'studySetId': client.study, 'before': snapshot, 'operations': changes.get('operations')}
            core(result, 'plan')
            validation = client.send('preview', plan=result)
            if validation['state'] != 'complete':
                save(args.output, validation)
                raise PlanError('Host preview rejected the plan; rejection saved.')
        elif args.action in ('preview', 'apply'):
            plan = load(args.plan); core(plan, 'plan')
            if plan['studySetId'] != client.study:
                raise PlanError('Plan belongs to another study set; no mutation sent.')
            if args.action == 'preview':
                result = client.send('preview', plan=plan)
            else:
                # A replay is answered by the durable receipt even if the old before-state has changed.
                previous = client.send('status', receipt_id=plan['requestId'])
                old = previous.get('result')
                if previous.get('state') != 'complete':
                    result = previous
                elif old:
                    result = client.send('apply', plan=plan)
                else:
                    validation = client.send('preview', plan=plan)
                    if validation['state'] != 'complete':
                        result = validation
                    else:
                        recovery = client.recovery_point(plan)
                        result = client.send('apply', plan=plan, recovery=recovery)
        else:
            result = client.send('status' if args.action == 'status' else 'retryIndex', receipt_id=args.request_id)
        save(args.output, result)
        receipt = result.get('result') if isinstance(result.get('result'), dict) else {}
        index = receipt.get('index') if isinstance(receipt.get('index'), dict) else {}
        summary = {'action': args.action, 'output': args.output, 'state': result.get('state', 'complete'),
                   'requestId': result.get('requestId'), 'result': result.get('result') if args.action in ('status', 'retry-index') else None}
        if args.action in ('preview', 'apply'):
            summary['planRequestId'] = plan['requestId']
            summary['transportRequestId'] = result.get('requestId')
        if result.get('error') or receipt.get('error'):
            summary['error'] = result.get('error') or receipt.get('error')
        if index.get('status') == 'failed':
            summary['indexError'] = index.get('error')
        print(json.dumps(summary, ensure_ascii=False))
        if (result.get('state') == 'failed' or receipt.get('status') in ('failed', 'uncertain', 'running')
                or index.get('status') == 'failed'):
            return 2
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (PlanError, OSError, ValueError, KeyError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
