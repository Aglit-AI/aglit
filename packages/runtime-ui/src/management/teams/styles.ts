export const appStyle = ".access-page main{max-width:1080px}.access-status{display:inline-block;border:1px solid var(--line);background:var(--aglit-color-raised);border-radius:6px;padding:4px 8px;font-size:11px}.access-team h2{font-size:16px}.access-team{background:var(--aglit-color-surface);border:1px solid var(--line);border-radius:12px;padding:24px;margin:20px 0}.access-add{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:20px}.access-add>input{min-width:230px;flex:1}.access-table-wrap{overflow-x:auto;margin:20px 0}.access-table{width:100%;border-collapse:collapse;text-align:left;white-space:nowrap}.access-table th,.access-table td{padding:12px 10px;border-bottom:1px solid var(--line);font-size:12px}.access-table th{font-size:11px;color:var(--muted);font-weight:550}.access-table small{display:block;font-size:10px;margin-top:5px;color:var(--muted)}\n@media(max-width:640px){.access-team{padding:18px}.access-add{gap:8px}.access-add>input{min-width:0;flex:1 1 200px}.access-table{white-space:normal}.access-table thead{display:none}.access-table tbody{display:block}.access-table tr{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;row-gap:6px;padding:14px 0;border-bottom:1px solid var(--line)}.access-table td{display:block;padding:0;border:0}.access-table td:first-child{grid-column:1;overflow-wrap:anywhere}.access-table td:nth-child(2){grid-column:1;grid-row:2}.access-table td:last-child{grid-column:2;grid-row:1/3;align-self:center}.access-table td:last-child button{font-size:11px;padding:6px 8px}.access-table-wrap{overflow:visible}}\n.resource-top{display:flex;align-items:center;justify-content:space-between;gap:12px}.back{display:inline-block;margin:4px 0 20px}#message{font-size:12px;line-height:1.6}#message:empty{display:none}@media(max-width:560px){main{padding:24px 16px}header{align-items:flex-start}h1{font-size:26px}}";
export const navigationStyle = `

@media(max-width:640px){.access-team .resource-top{flex-wrap:wrap;align-items:flex-start}.access-team .resource-top h2{flex-basis:100%;margin-bottom:0}}
.header-back{display:block;width:max-content;margin:0 0 8px;color:var(--ink);font-size:12px;font-weight:600;text-decoration:none}.header-back:hover{text-decoration:underline}.header-back[hidden]{display:none}
.team-list{background:var(--aglit-color-surface);border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-top:20px}
.team-list-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:16px;align-items:center;min-height:64px;padding:20px 24px;border-bottom:1px solid var(--line);color:var(--ink);text-decoration:none}
.team-list-row:last-child{border-bottom:0}.team-list-row:hover{background:var(--aglit-color-raised);text-decoration:none}.team-list-row[hidden]{display:none}
.team-list-copy{min-width:0}.team-list-copy strong{font-size:14px;overflow-wrap:anywhere}.team-list-copy small{display:block;margin-top:6px;font-size:12px;color:var(--muted)}.team-list-arrow{font-size:20px;color:var(--muted)}.team-list-copy .team-list-owner{margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.team-detail-owner{display:block;margin:8px 0 12px;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.team-list-owner[hidden],.team-detail-owner[hidden]{display:none}.team-owner-line{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}.team-owner-line>small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.team-owner-request{color:var(--text)}.team-owner-actions{display:inline-flex;gap:6px;margin-inline-start:auto}.team-owner-actions:empty{display:none}.team-list-owner.team-owner-line{display:flex}
@media(max-width:560px){.team-list-row{padding:18px 16px}}
`;



export const teamLayoutStyle = `
.team-dialog-note{margin:0;padding:8px 10px;border:1px solid rgb(var(--aglit-color-warning-rgb,133 77 14) / .45);border-radius:8px;background:rgb(var(--aglit-color-warning-rgb,133 77 14) / .1);color:var(--ink)}
main header{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start}main header>div:first-child{min-width:0}main header .refresh-tools{padding-top:3px}
.team-list details+details{border-top:1px solid var(--line)}
.team-list details>summary{list-style:none;cursor:pointer}
.team-list-name{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px}
.team-edit{color:var(--aglit-color-link);font-size:12px;text-decoration:none}.team-edit:hover{text-decoration:underline}
.team-roster h3{font-size:13px;margin:16px 0 8px}.team-roster ul{padding-left:20px;overflow-wrap:anywhere}
.team-roster-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:16px 0 8px}.team-roster-heading h3{margin:0}.team-roster-heading button{padding:5px 10px}
.team-pagination{display:flex;align-items:center;justify-content:flex-end;gap:10px;margin:8px 0}
.team-pagination[hidden],.team-list[hidden],.access-table tr[hidden]{display:none}.team-list details>summary::-webkit-details-marker{display:none}
.team-list details[open]>summary{border-bottom:1px solid var(--line)}.team-list details[open] .team-list-arrow{transform:rotate(90deg)}
.team-personal-content{padding:16px 24px}.team-personal-content ul{padding-left:20px}.team-personal-content p:first-child{margin-top:0}
.team-security-control{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:16px 0}.team-security-control strong,.team-security-control small{display:block}.team-security-control small{margin-top:6px;max-width:60ch;line-height:1.6}.team-security-control input[type=checkbox]{width:auto;min-height:0;padding:0;margin:0;accent-color:var(--aglit-color-primary)}
.team-connection-warning:not([hidden]){display:inline-grid;place-items:center;margin-inline-start:5px;width:13px;height:13px;vertical-align:middle;border:1px solid currentColor;border-radius:50%;font-size:9px;font-weight:700;line-height:1;color:var(--aglit-color-danger)}
.team-back-control{display:inline-flex;align-items:center;gap:8px;min-height:34px;padding:5px 10px;border:1px solid var(--line);border-radius:7px;font-weight:600;color:var(--ink)}
.team-back-control:hover{background:var(--aglit-color-raised);text-decoration:none}
.team-pairing-action:not([hidden]){margin-bottom:8px}.team-pairing-action .team-connection-warning{margin-inline:0 4px}
.team-detail-panel{min-width:0;overflow-wrap:anywhere}
.team-setting-form{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 8px;align-items:end;margin-bottom:16px}
.team-setting-form label{display:grid;gap:4px;font-weight:550}
.team-setting-form input{width:100%;box-sizing:border-box;margin:0}
.team-setting-form small{grid-column:1/-1}
.team-detail-panel .team-roster>h3,.team-detail-panel .team-roster-heading{margin-top:4px}
.team-detail-panel .aglit-password-list{margin-top:16px}
.team-humans{container:team-humans / inline-size}
.team-human-header,.team-human-tools{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap}
.team-human-header{justify-content:space-between;margin-bottom:12px}
.team-human-header h3{font-size:15px;margin:0}
.team-human-tools{flex:1 1 240px;justify-content:flex-end}
.team-human-tools input{flex:1 1 130px;min-width:0;max-width:240px;margin:0}
.team-human-invite{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:8px 10px;margin:0 0 14px;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--aglit-color-raised)}
.team-human-invite[hidden]{display:none}
.team-human-invite label{display:grid;min-width:0;gap:4px;font-weight:550}
.team-human-invite select,.team-invite-link-form select{min-height:40px;max-width:100%;margin:0;border:1px solid var(--line);border-radius:8px;padding:8px 12px;background:var(--surface);color:var(--ink);font:inherit}
.team-invite-actions{grid-column:1/-1;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
.team-invite-actions button{margin:0}
.team-invite-grant{line-height:1.5;color:var(--ink);overflow-wrap:anywhere}
.team-invite-link-share .team-invite-grant{flex-basis:100%;margin:0}
@container team-humans (max-width:28rem){
  .team-human-invite{grid-template-columns:minmax(0,1fr)}
  .team-human-invite button{width:100%}
}
.team-human-invite input{width:100%;min-width:0;box-sizing:border-box;margin:0}
.team-human-invite p{grid-column:1/-1;margin:0}
.team-humans .access-table-wrap{margin:0}
.team-humans .access-table{white-space:normal}
.team-humans .access-table td,.team-humans .access-table th{padding:10px 8px}
.team-human-identity{display:flex;align-items:center;gap:10px;min-width:0}
.team-human-identity strong{font-weight:600;overflow-wrap:anywhere}
.team-human-avatar{display:grid;place-items:center;flex:none;width:32px;height:32px;border:1px solid var(--line);border-radius:9px;background:var(--aglit-color-raised);color:var(--ink);font-size:13px;font-weight:650}
.team-humans [data-member-status=pending]{background:color-mix(in srgb,var(--aglit-color-warning) 12%,var(--aglit-color-surface));color:var(--aglit-color-warning);border-color:color-mix(in srgb,var(--aglit-color-warning) 12%,var(--aglit-color-surface))}
.team-role-select{display:inline-flex;align-items:center;position:relative;box-sizing:border-box;max-width:100%;min-height:36px;padding:8px 11px;padding-inline-end:24px;border:1px solid var(--aglit-color-border);border-radius:8px;background:var(--aglit-color-surface);color:var(--ink)}
.team-role-select select{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0}
.team-role-select:has(select:focus-visible){outline:2px solid var(--accent);outline-offset:2px}
.team-role-select:has(select:disabled){opacity:.55}
.team-role-select::after{content:'';position:absolute;inset-inline-end:9px;width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(-2px) rotate(45deg);pointer-events:none}
.team-human-actions button+button{margin-inline-start:6px}
.team-human-actions:empty::after{content:'—';color:var(--muted)}
@container team-humans (max-width:34rem){
  .team-human-tools{justify-content:flex-start}
  .team-human-tools input{max-width:none}
  .team-humans .access-table thead{display:none}
  .team-humans .access-table tbody{display:block}
  .team-humans .access-table tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 8px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line)}
  .team-humans .access-table td{padding:0;border:0;min-width:0}
  .team-humans .access-table td:first-child{grid-column:1;grid-row:1}
  .team-humans .access-table td:nth-child(2){grid-column:2;grid-row:1;text-align:right}
  .team-humans .access-table td:last-child{grid-column:1/-1;grid-row:2;padding-inline-start:42px}
  .team-humans .access-table td:last-child:empty{display:none}
}
.team-account-pool ul{list-style:none;padding:0;margin:0}
.team-account-pool h4{font-size:12px;margin:14px 0 4px;overflow-wrap:anywhere}
.team-account-pool [role=status]{margin:8px 0}.team-account-pool [role=status]:empty{display:none}
.team-settings-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.team-settings-heading h3{margin:0}
.team-settings-heading button{margin:0}
.team-invite-link-form{display:grid;gap:8px;justify-items:start;margin-bottom:12px}
.team-invite-link-form label{margin:0}
.team-invite-link-form label:has(select),.team-invite-link-form label:has(textarea){display:grid;gap:4px;width:100%;font-weight:550}
.team-invite-link-form textarea{width:100%;resize:vertical;padding:8px 11px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);font:inherit}
.team-invite-link-form input[type=checkbox]{width:auto;min-height:0;accent-color:var(--aglit-color-primary)}
.team-invite-link-form p{margin:0}
.team-invite-link-share{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.team-invite-link-share[hidden]{display:none}
.team-invite-link-share input{flex:1 1 220px;min-width:0;margin:0}
.team-pool-account{display:flex;align-items:center;gap:10px;margin:0;padding:7px 0;overflow-wrap:anywhere}
.team-pool-entry{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;border-bottom:1px solid var(--line)}.team-pool-row-action{flex:none}
.team-pool-account span,.team-pool-account small{display:block;min-width:0}
.team-pool-models{margin-top:6px}.team-pool-models summary{cursor:pointer}.team-pool-models ul{padding-left:16px;list-style:disc}
.team-session-scope{display:inline-flex;gap:2px;padding:2px;margin:0 0 10px;border:1px solid var(--line);border-radius:8px}.team-session-scope button{min-height:32px;margin:0;padding:4px 12px;border:0;border-radius:6px;background:transparent;color:var(--muted)}.team-session-scope button[aria-checked=true]{background:var(--aglit-color-raised);color:var(--ink);font-weight:650}.team-session-badge{font-size:11px;padding:1px 6px;border:1px solid var(--line);border-radius:999px;color:var(--muted)}.team-session-member{display:block!important;padding:10px 0 4px!important}.team-session-member>.team-session-list{margin-top:4px;padding-left:12px}.team-pool-actions{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;margin-top:10px}
.team-roster .team-folder-list{list-style:none;padding:0;margin:0}
.team-folder-list li{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 12px;padding:8px 0;border-bottom:1px solid var(--line)}
.team-folder-list small{display:block}
.team-custom-model-form{display:grid;gap:12px}.team-custom-model-form label{display:grid;gap:5px;margin:0;font-weight:550}
.team-custom-model-form input,.team-custom-model-form select{width:100%;box-sizing:border-box;margin:0}
.team-custom-model-form small{color:var(--muted);font-weight:400}.team-custom-model-form [role=alert]{margin:0;color:var(--aglit-color-danger)}.team-custom-model-form [role=alert]:empty{display:none}
.team-create{background:var(--aglit-color-primary)!important;color:var(--aglit-color-on-primary)!important;border-color:var(--aglit-color-primary)!important}.team-create:hover{opacity:.9}
.team-squads .team-human-tools button{margin:0}
.team-squads [role=status]:empty{display:none}
.team-squad-empty{margin:0;padding:18px 16px;border:1px dashed var(--line);border-radius:10px;color:var(--muted);line-height:1.55}
.team-squad-rows,.team-squad-people{list-style:none;padding:0;margin:0}
.team-squad-row{display:grid;grid-template-columns:minmax(9rem,14rem) minmax(0,1fr) auto;gap:10px 16px;align-items:start;padding:14px 0;border-bottom:1px solid var(--line)}
.team-squad-row:first-child{padding-top:4px}.team-squad-row:last-child{border-bottom:0}
.team-squad-summary{display:grid;gap:3px;min-width:0;padding-top:6px}
.team-squad-summary strong{font-size:14px;font-weight:650;overflow-wrap:anywhere}
.team-squad-people{display:grid;gap:8px;min-width:0}
.team-squad-people small,.team-squad-choice small{display:block;color:var(--muted);font-size:11px}
.team-squad-people .muted{padding-top:6px}
.team-squad-edit{margin:0}
@container team-humans (max-width:34rem){
  .team-squad-row{grid-template-columns:minmax(0,1fr) auto}
  .team-squad-summary{grid-column:1;grid-row:1}
  .team-squad-edit{grid-column:2;grid-row:1}
  .team-squad-people{grid-column:1/-1;grid-row:2}
}
.team-squad-dialog{max-width:520px}
.team-squad-dialog form>label{display:grid;gap:6px;margin:16px 0;font-weight:550}
.team-squad-dialog form>label input{width:100%;margin:0}
.team-squad-members{min-width:0;margin:0;max-height:min(46vh,360px);overflow-y:auto;border:1px solid var(--line);border-radius:10px;padding:4px 0}
.team-squad-members legend{float:left;width:100%;padding:8px 12px 4px;margin:0;color:var(--muted);font-size:11px}
.team-squad-members>p{clear:both;margin:0;padding:8px 12px}
.team-squad-choice{clear:both;display:flex;align-items:center;gap:10px;margin:0;padding:8px 12px;cursor:pointer;border-top:1px solid var(--line)}
.team-squad-choice:first-of-type{border-top:0}
.team-squad-choice:hover{background:var(--aglit-color-raised)}
.team-squad-choice input[type=checkbox]{flex:none;width:16px;height:16px;margin:0;accent-color:var(--aglit-color-primary)}
.team-squad-choice:has(input:focus-visible){outline:2px solid var(--accent);outline-offset:-2px}
.team-squad-choice-text{display:block;min-width:0}
.team-squad-choice-text strong{font-weight:600;overflow-wrap:anywhere}
.team-squad-dialog .dialog-error{margin:10px 0 0;color:var(--aglit-color-danger)}.team-squad-dialog .dialog-error:empty{display:none}
.team-squad-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.team-squad-footer button{margin:0}
.team-squad-delete{margin-inline-end:auto!important;color:var(--aglit-color-danger);border-color:color-mix(in srgb,var(--aglit-color-danger) 40%,var(--line))}
.team-squad-delete:hover{background:color-mix(in srgb,var(--aglit-color-danger) 10%,var(--aglit-color-surface))}
.team-transfer-pending{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px 12px;margin:8px 0 4px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--aglit-color-warning) 35%,var(--line));border-radius:10px;background:color-mix(in srgb,var(--aglit-color-warning) 8%,var(--aglit-color-surface))}
.team-transfer-copy{display:grid;gap:3px;min-width:0}
.team-transfer-copy strong{font-size:12px;font-weight:650;color:var(--aglit-color-warning)}
.team-transfer-copy small{color:var(--muted);font-size:11px;line-height:1.5;overflow-wrap:anywhere}
.team-transfer-copy .team-transfer-warning{color:var(--ink)}
.team-transfer-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.team-transfer-actions button{margin:0;min-height:34px;padding:6px 12px}
@media(pointer:coarse){.team-transfer-actions button{min-height:44px;min-width:44px}}
@media(max-width:560px){.team-transfer-pending{grid-template-columns:minmax(0,1fr)}.team-transfer-actions{justify-content:stretch}.team-transfer-actions button{flex:1 1 0}}
`;
