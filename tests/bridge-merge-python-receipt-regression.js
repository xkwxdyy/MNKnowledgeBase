'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {fixture} = require('./bridge-merge-single-excerpt-regression');

const root = JSON.parse(process.env.MNKB_PROJECT_ROOTS || '{}').mathresearchos;
assert(root && path.isAbsolute(root), 'MNKB_PROJECT_ROOTS must provide an absolute mathresearchos project root');
const previewSource = fixture();
const preview = previewSource.preview().receipt;
const mergeSource = fixture();
const mergePreview = mergeSource.preview();
const merged = mergeSource.execute(mergePreview).receipt;
const repeatSource = fixture();
repeatSource.execute(repeatSource.preview());
const alreadyMerged = repeatSource.preview().receipt;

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

preview, merged, already_merged = json.load(sys.stdin)
for receipt in (preview, merged, already_merged):
    assert verify(receipt) == receipt

requests = []
def rpc(message, **kwargs):
    requests.append(receipt_identity(message))
    receipt = preview if requests[-1]["mode"] == "preview" else merged
    return {"ok": True, "verifiedReceipt": True, "receipt": verify(receipt)}

requests.clear()
preview_only = merge_submit(rpc, preview["targetNoteId"], preview["sourceNoteId"],
                            anchor=preview["anchorNoteId"], study=preview["studySetId"], commit=False)
assert preview_only["ok"] is True and preview_only["verifiedReceipt"]
assert len(requests) == 1 and requests[0]["mode"] == "preview"

requests.clear()
committed = merge_submit(rpc, preview["targetNoteId"], preview["sourceNoteId"],
                         anchor=preview["anchorNoteId"], study=preview["studySetId"], commit=True)
assert committed["ok"] is True and committed["verifiedReceipt"]
assert [request["mode"] for request in requests] == ["preview", "merge"]
assert committed["receipt"]["mergeStatus"] == "merged"
assert committed["receipt"]["excerptIndex"] == 1
assert committed["receipt"]["sourceOwnerNoteId"] == preview["targetNoteId"]

already = merge_submit(lambda message, **kwargs: {"ok": True, "verifiedReceipt": True,
                        "receipt": verify(already_merged)},
                       already_merged["targetNoteId"], already_merged["sourceNoteId"],
                       anchor=already_merged["anchorNoteId"], study=already_merged["studySetId"], commit=True)
assert already["ok"] is True and already["receipt"]["mergeStatus"] == "alreadyMerged"
assert already["receipt"]["excerptIndex"] == 1
`,root],{input:JSON.stringify([preview,merged,alreadyMerged]),encoding:'utf8'});
if (result.error) throw result.error;
assert.equal(result.status,0,result.stderr || result.stdout);
console.log('MNKB terminal RPC accepts preview, merge and alreadyMerged receipts.');
