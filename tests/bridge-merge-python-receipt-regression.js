'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {fixture} = require('./bridge-merge-single-excerpt-regression');

const root = JSON.parse(process.env.MNKB_PROJECT_ROOTS || '{}').mathresearchos;
assert(root && path.isAbsolute(root), 'MNKB_PROJECT_ROOTS must provide an absolute mathresearchos project root');
const f = Object.assign(fixture(),{nested:true,numericUndo:true,oldUndo:true});
const {receipt} = f.preview();
const writing = Object.assign(fixture(),{oldUndo:true,failMove:true});
const writingPreview = writing.preview();
const {receipt:preview} = writingPreview;
const {receipt:merged} = writing.execute(writingPreview);
const result = spawnSync('python3',['-B','-c',String.raw`
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]) / "system" / "scripts"))
from mn_addon_rpc import terminal_receipt
from mn_kb_terminal_rpc import STATES, merge_submit, receipt_identity

def verify(raw, **overrides):
    expected = {**receipt_identity(raw["requestMessage"]),
                **{key: raw[key] for key in ("rpcId", "anchorNoteId", "studySetId")}, **overrides}
    fields = {"bridgeRpcResult": json.dumps(raw), "bridgeRpcStatus": raw["state"],
              "bridgeRpcId": raw["rpcId"], "bridgeRpcResultId": raw["rpcId"]}
    return terminal_receipt(fields, expected, STATES, allow_chunks=True)

receipt, preview, merged = json.load(sys.stdin)
verified = verify(receipt)
assert verified == receipt
assert type(verified["undoDiagnostic"]["canUndoValue"]) is int
assert verified["undoDiagnostic"]["canUndoValue"] == 1
assert type(verified["undoDiagnostic"]["canRedoValue"]) is int
assert verified["undoDiagnostic"]["canRedoValue"] == 0
try:
    verify(receipt, studySetId="OTHER")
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

assert verify(merged) == merged
assert merged["mergeDiagnostic"]["stage"] == "move_to_excerpt"
assert merged["mergeDiagnostic"]["causeError"] == "BRIDGE_MERGE_RESULT_UNVERIFIED"
assert all(value is None or type(value) in (bool, int, str) for value in merged["mergeDiagnostic"].values())

def write_rpc(message, **kwargs):
    mode = receipt_identity(message)["mode"]
    raw = preview if mode == "preview" else merged
    return {"ok": mode == "preview", "verifiedReceipt": True, "receipt": verify(raw)}

result = merge_submit(write_rpc, merged["targetNoteId"], merged["sourceNoteId"],
                      anchor=merged["anchorNoteId"], study=merged["studySetId"], commit=True)
assert result["ok"] is False and result["verifiedReceipt"]
assert result["errorCode"] == "BRIDGE_MERGE_ROLLBACK_UNVERIFIED"
assert result["receipt"]["mergeDiagnostic"] == merged["mergeDiagnostic"]
`,root],{input:JSON.stringify([receipt,preview,merged]),encoding:'utf8'});
if (result.error) throw result.error;
assert.equal(result.status,0,result.stderr || result.stdout);
