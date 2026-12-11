'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {fixture} = require('./bridge-merge-single-excerpt-regression');

const root = JSON.parse(process.env.MNKB_PROJECT_ROOTS || '{}').mathresearchos;
assert(root && path.isAbsolute(root), 'MNKB_PROJECT_ROOTS must provide an absolute mathresearchos project root');
const f = Object.assign(fixture(),{nested:true,numericUndo:true,oldUndo:true});
const {receipt} = f.preview();
const result = spawnSync('python3',['-B','-c',String.raw`
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]) / "system" / "scripts"))
from mn_addon_rpc import terminal_receipt
from mn_kb_terminal_rpc import STATES, merge_submit, receipt_identity

receipt = json.load(sys.stdin)
expected = {**receipt_identity(receipt["requestMessage"]),
            **{key: receipt[key] for key in ("rpcId", "anchorNoteId", "studySetId")}}
assert "undoDiagnostic" not in expected
fields = {"bridgeRpcResult": json.dumps(receipt), "bridgeRpcStatus": receipt["state"],
          "bridgeRpcId": receipt["rpcId"], "bridgeRpcResultId": receipt["rpcId"]}
verified = terminal_receipt(fields, expected, STATES, allow_chunks=True)
assert verified == receipt
assert type(verified["undoDiagnostic"]["canUndoValue"]) is int
assert verified["undoDiagnostic"]["canUndoValue"] == 1
assert type(verified["undoDiagnostic"]["canRedoValue"]) is int
assert verified["undoDiagnostic"]["canRedoValue"] == 0
try:
    terminal_receipt(fields, {**expected, "studySetId": "OTHER"}, STATES, allow_chunks=True)
except ValueError:
    pass
else:
    raise AssertionError("diagnostic receipt bypassed identity check")

requests = []
def rpc(message, **kwargs):
    requests.append(message)
    return {"ok": True, "verifiedReceipt": True, "receipt": verified}

for commit in (False, True):
    requests.clear()
    result = merge_submit(rpc, receipt["targetNoteId"], receipt["sourceNoteId"],
                          anchor=receipt["anchorNoteId"], study=receipt["studySetId"], commit=commit)
    assert len(requests) == 1 and receipt_identity(requests[0])["mode"] == "preview"
    assert result["ok"] is not commit and result["verifiedReceipt"]
    assert result["receipt"]["undoDiagnostic"] == verified["undoDiagnostic"]
    if commit:
        assert result["error"] == "BRIDGE_MERGE_UNDO_UNAVAILABLE"
`,root],{input:JSON.stringify(receipt),encoding:'utf8'});
if (result.error) throw result.error;
assert.equal(result.status,0,result.stderr || result.stdout);
