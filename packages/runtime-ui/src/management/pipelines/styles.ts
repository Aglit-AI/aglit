export const appStyle = `
.pipeline-proof{margin:12px 0;overflow-wrap:anywhere}.pipeline-proof>small{display:block;margin:6px 0}.proof-case{border-top:1px solid var(--line);padding:12px 0}.proof-case>strong{margin-right:12px}.proof-evidence{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin-top:8px}.proof-reference{white-space:pre-wrap;overflow-wrap:anywhere}.proof-evidence img{display:block;max-width:100%;width:280px;max-height:180px;object-fit:contain;object-position:left;border:1px solid var(--line)}.proof-evidence a:focus-visible{outline:2px solid #2563eb;outline-offset:3px}
.header-back{display:block;width:max-content;margin:0 0 8px;font-size:12px;font-weight:600}.pipeline-list{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-top:6px}.list-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:16px;align-items:center;min-height:64px;padding:20px 24px;border-bottom:1px solid var(--line);color:var(--ink)}.list-row:last-child{border:0}.list-row:hover{background:#f5f5f5;text-decoration:none}.list-row strong{font-size:14px}.list-arrow{font-size:20px;color:var(--muted)}.pipeline-copy{min-width:0}.pipeline-description{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:6px;font-size:12px;line-height:1.5;color:var(--muted)}
.stages{display:flex;flex-direction:column;gap:12px;align-items:stretch;max-width:960px;margin:0 auto}.source{background:#fff;border:1px solid #e3e3e3;border-radius:12px;padding:20px}.stage{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}.stage-heading{padding:18px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--line);background:#fafafa}.stage-heading h3{font-size:15px;letter-spacing:-.2px}.resources{padding:0 18px}.resource{padding:18px 0;border-bottom:1px solid var(--line)}.resource:last-child{border:0}.resource-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px}.resource h3{font-size:12px}.resource p{font-size:12px;color:var(--muted);margin:9px 0}.resource small,.resource a{font-size:11px}.workflows .workflow-row{margin-top:8px}.workflow-panel summary{font-size:12px;font-weight:550;padding:4px 0}.workflow-panel summary .status{margin-left:6px}.workflow-panel p,.workflow-panel small{font-size:11px;color:var(--muted);line-height:1.5;margin:5px 0 0}.stages>.workflows{margin:0}.native-progression{display:flex;justify-content:center;align-items:center;gap:18px;min-height:26px}.platform-progression{display:inline-flex;align-items:center;gap:5px}.platform-progression small{font-size:10px;color:var(--muted)}

#pipeline-detail{max-width:960px;margin:0 auto}#pipeline-detail>p{font-size:12px}.section-heading,.saved-workflows>h2{font-size:14px;font-weight:550;margin:20px 0 12px}.workflows{padding:16px;margin:14px 0;background:#fff;border:1px solid var(--line);border-radius:12px}.workflow-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}.workflow-heading h3{font-size:10px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:1px}.workflow-heading h2{font-size:14px;font-weight:550}.workflow-heading small{text-align:right;font-size:10px}.release-target>p{font-size:12px;margin:9px 0;overflow-wrap:anywhere}.release-target>small{display:block;font-size:11px;color:var(--muted);margin-bottom:12px}.release-workflow{display:flex;flex-direction:column;gap:8px;align-items:stretch}.workflow-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px 12px;padding:12px;background:#fafafa;border:1px solid #e5e5e5;border-radius:8px}.release-stage{min-width:0;position:relative;overflow:hidden}.release-stage h3{font-size:12px;font-weight:550;margin:0}.workflow-detail{grid-column:1/-1;font-size:11px;color:var(--muted);overflow-wrap:anywhere;line-height:1.5}.status{display:inline-block;white-space:nowrap;font-size:10px;font-weight:550;color:#555;background:#f2f2f2;padding:4px 7px;border-radius:5px}.status.good{color:#166534;background:#dcfce7}.status.running{color:#075985;background:#e0f2fe}.status.failed,.status.blocked{color:#991b1b;background:#fee2e2}.cd-badge{border:1px solid transparent;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:600}.cd-badge.good{color:#166534;background:#dcfce7;border-color:#bbf7d0}.cd-badge.blocked{color:#991b1b;background:#fee2e2;border-color:#fecaca}.cd-badge.running{background:#e0f2fe;color:#075985}
.saved-workflows{margin-top:24px}.saved-workflows>p,.saved-workflows>small,.saved-workflows .workflows{font-size:11px}.saved-workflows .workflows>h3{font-size:14px;margin-bottom:8px}.saved-workflows h4{font-size:12px;margin-top:14px}.saved-workflows details{margin-top:8px}.saved-workflows summary{font-size:12px;font-weight:550;padding:4px 0}.saved-workflows .workflows>small{display:block;margin-top:5px}.stage-arrow{position:relative;align-self:center;display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;margin:0;padding:0;border:1px solid var(--line);border-radius:50%;font-size:22px;line-height:1;cursor:pointer}.stage-arrow.enabled{color:#166534;background:#f0fdf4;border-color:#bbf7d0}.stage-arrow.disabled{color:#991b1b;background:#fff1f2;border-color:#fecaca}.stage-arrow.unavailable{color:var(--muted);background:#f5f5f5}.stage-arrow:focus-visible{outline:2px solid #2563eb;outline-offset:3px}#message{font-size:12px;white-space:pre-wrap;background:#eee;padding:12px;border-radius:8px}#message:empty{display:none}
.platform-flow{max-width:900px;margin:20px auto}.platform-flow>.release-stage{max-width:360px;margin:0 auto;background:#fff}.platform-branches{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:32px;padding-top:22px;position:relative}.platform-branches:before{content:'';position:absolute;top:10px;left:25%;right:25%;border-top:1px solid #d4d4d4}.platform-flow>.release-stage:after{content:'';position:absolute;left:50%;bottom:-12px;height:12px;border-left:1px solid #d4d4d4}.platform-flow>.release-stage{overflow:visible}.platform-lane{display:flex;flex-direction:column;min-width:0;align-items:stretch;position:relative}.platform-lane:before{content:'';position:absolute;top:-12px;left:50%;height:12px;border-left:1px solid #d4d4d4}.platform-name{text-align:center;font-size:12px;font-weight:600;margin:0;background:var(--bg,#fafafa);align-self:center;padding:0 10px;z-index:1}.platform-lane .release-stage{background:#fff;padding:14px 16px}.platform-lane .release-stage a,.platform-lane .release-stage>small{grid-column:1/-1;font-size:11px;color:var(--muted)}.platform-lane .lane-workflows{background:#fafafa;border-style:dashed}.stage-arrow:before{content:'';position:absolute;left:50%;top:-9px;height:8px;border-left:1px solid currentColor}.stage-arrow:hover:not(:disabled){filter:brightness(.96)}.stage-arrow.disabled:after{content:'';position:absolute;width:20px;border-top:2px solid currentColor;transform:rotate(-35deg)}.stage-arrow:disabled{cursor:default;opacity:.5}.list-row .cd-badge{font-size:10px}.platform-flow .workflow-detail{font-size:10px}.review-reason{white-space:pre-wrap;overflow-wrap:anywhere}.review-note textarea{display:block;box-sizing:border-box;width:100%;margin:8px 0;padding:8px;border:1px solid var(--line);border-radius:6px;resize:vertical;font:inherit}.lane-workflows>a{display:block;font-size:11px;margin-top:10px}

@media(max-width:700px){main{padding:20px 16px}header{align-items:flex-start;gap:12px}h1{font-size:24px}.refresh-tools{gap:4px;max-width:125px}.sync-state{font-size:10px;text-align:right}.list-row{padding:18px 16px}.workflows,.source{padding:14px}.stage-heading{padding:14px}.resources{padding:0 14px}.workflow-heading{flex-wrap:wrap}.workflow-row{padding:10px}.platform-branches{gap:12px}.platform-lane .release-stage{padding:10px}.list-row{gap:8px}.list-row .cd-badge{max-width:110px;white-space:normal;text-align:center;font-size:9px}.list-arrow{display:none}.list-row{grid-template-columns:minmax(0,1fr) auto}}
`;

export const stageActivityStyle = `
.release-workflow{align-items:center;width:100%;min-width:0}
.release-stage{width:320px;max-width:100%;flex:none;grid-template-columns:minmax(0,1fr) auto;box-sizing:border-box}
.release-stage>small,.release-stage>.step-employee,.release-stage>p,.release-stage>button{grid-column:1/-1}
.release-stage>h3{min-width:0;overflow-wrap:anywhere}.release-stage>.status{justify-self:end;align-self:start;width:max-content;max-width:100%}.release-stage>button{min-width:0;max-width:100%;white-space:normal;overflow-wrap:anywhere;text-align:left}
.platform-flow{display:flex;flex-direction:column;align-items:center;width:100%;max-width:none}
.platform-flow>.release-stage{width:320px;max-width:100%}
.platform-branches{display:flex;justify-content:center;align-items:flex-start;flex-wrap:wrap;gap:32px;width:100%;padding-top:0}
.platform-branches:before,.platform-flow>.release-stage:after,.platform-lane:before{display:none}
.platform-branches>.platform-lane,.platform-branches>.release-workflow{width:320px;max-width:100%;flex:none}
.platform-lane{align-items:center;width:100%}
.workflows.production{width:320px;max-width:100%;box-sizing:border-box;margin:0;padding:12px;border-style:dashed;background:#fafafa}
.release-stage>.workflows.production{grid-column:1/-1;width:100%;margin-top:8px}
.workflows.production>h3{text-align:center;font-size:11px;color:var(--muted);margin-bottom:10px}
.workflows.production .release-stage{width:100%;background:#fff}
.workflows.production .workflow-row{margin-top:0}
.pipeline-controls,.pipeline-history{width:100%;max-width:672px;margin-left:auto;margin-right:auto}
.pipeline-controls{margin-top:24px}.pipeline-controls>details{margin-top:12px}
.release-stage .step-employee{margin:0;overflow-wrap:anywhere;font-size:11px}
@media(max-width:700px){.platform-branches{gap:24px}.release-stage{width:320px}.pipeline-controls .workflow-row{grid-template-columns:minmax(0,1fr) auto}}
.step-connector{display:grid;align-self:center;place-items:center;width:26px;height:24px;font-size:19px;font-weight:700;line-height:1;color:#737373}
.step-connector.paused{color:#92400e;background:#fef3c7;border-radius:6px}
button.step-connector{border:1px solid currentColor;cursor:pointer;padding:0}
button.step-connector:disabled{cursor:default;opacity:.55}
button.step-connector:focus-visible{outline:2px solid #2563eb;outline-offset:3px}
.step-connector.completed{color:#166534;background:#dcfce7;border-radius:6px}
.step-connector.stopped{color:#991b1b;background:#fee2e2;border-radius:6px}
.pipeline-flow{gap:0}.flow-caption{width:100%;max-width:720px;margin:4px auto 20px}.flow-caption h2{font-size:14px;font-weight:600;margin:0 0 6px}.flow-caption p{font-size:12px;line-height:1.5;color:var(--muted);margin:0}.pipeline-flow .step-connector{display:inline-flex;gap:7px;width:auto;min-width:26px;min-height:26px;height:auto;padding:3px 7px;box-sizing:border-box;margin:8px 0}.connector-label{font-size:10px;font-weight:600;line-height:1.3}.parallel-group{display:flex;flex-direction:column;align-items:center;gap:12px;width:100%;padding:8px 0}.parallel-heading{font-size:11px;font-weight:600;color:var(--muted);margin:0}.parallel-group>.platform-branches{gap:24px;align-items:stretch}.parallel-group>.platform-branches>.branch-lane{width:346px;max-width:100%;box-sizing:border-box;padding:12px;border:1px solid var(--line);border-radius:12px;background:#fafafa}.branch-lane>.platform-name{font-size:12px;font-weight:600;background:#fafafa}.branch-direction{font-size:19px;line-height:1;margin:8px 0;color:#737373}.parallel-join{font-size:11px;line-height:1.5;color:var(--muted);text-align:center;margin:0;padding:6px 12px;border:1px solid var(--line);border-radius:999px;background:#fff}.flow-end{margin:0;font-size:11px;font-weight:600;color:var(--muted);padding:6px 12px;border:1px solid var(--line);border-radius:999px}.pipeline-flow>.release-workflow{width:100%}@media(max-width:700px){.flow-caption{margin-bottom:16px}.parallel-group>.platform-branches{gap:20px}.parallel-group>.platform-branches>.branch-lane{width:346px;padding:12px}.parallel-join{max-width:280px}}
.workflows.parallel-workflows-group{width:672px;max-width:100%;padding:0;border:0;background:transparent}.parallel-workflows-group>.workflow-items{flex-direction:row;flex-wrap:wrap;align-items:stretch;justify-content:center;gap:12px}.parallel-workflows-group>.workflow-items>.release-stage{width:320px;max-width:100%}
.pipeline-history{margin-top:24px;font-size:12px}.pipeline-history>summary{font-weight:550;cursor:pointer}.pipeline-history>.saved-workflows{margin-top:12px}
.target-metadata{grid-column:1/-1;display:grid;grid-template-columns:max-content minmax(0,1fr);gap:5px 12px;margin:0;font-size:11px;line-height:1.5}.target-metadata:empty{display:none}.target-metadata dt{color:var(--muted)}.target-metadata dd{margin:0;overflow-wrap:anywhere}.target-metadata a{color:var(--ink);text-decoration:underline;text-underline-offset:2px}.platform-lane>.target-metadata{margin:8px 0}.release-stage .target-metadata a{color:var(--ink)}
.step-logs{grid-column:1/-1;min-width:0}.step-logs>small{display:block}.step-logs pre{max-height:320px;overflow:auto;white-space:pre-wrap;background:#f5f5f5;border:1px solid var(--line);padding:10px;border-radius:6px}.step-logs [role=status]{display:block;margin:6px 0}
.stage-activity{display:inline-flex;align-items:center;gap:6px;font-weight:600}.stage-activity:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;animation:stage-pulse 1.2s ease-in-out infinite}.release-stage.is-running:after{content:"";position:absolute;bottom:0;left:0;width:36%;height:2px;background:#333;animation:stage-sweep 1.6s ease-in-out infinite alternate}@keyframes stage-pulse{50%{opacity:.35;transform:scale(1.35)}}@keyframes stage-sweep{from{transform:translateX(-100%)}to{transform:translateX(280%)}}@media(prefers-reduced-motion:reduce){.release-stage.is-running:after,.stage-activity:before{animation:none}}
`;

export const stageCardStyle = `
.pipeline-flow.pipeline-flow{display:flex;flex-direction:column;align-items:stretch;gap:0;width:100%;max-width:760px;box-sizing:border-box;margin:16px auto;padding:20px;border:1px solid #dde2ea;border-radius:22px;background:linear-gradient(160deg,#f7f8fa,#edf0f5)}
.pipeline-flow .release-workflow,.pipeline-flow .workflow-children{display:flex;flex-direction:column;align-items:stretch;gap:0;width:100%}
.pipeline-flow .release-stage{position:relative;display:grid;grid-template-columns:40px minmax(0,1fr) auto;grid-template-areas:"icon title status" "icon detail status";column-gap:14px;row-gap:1px;align-items:center;width:100%;max-width:none;box-sizing:border-box;margin:0;padding:12px 16px 12px 12px;background:#fff;border:1px solid #d9dee7;border-radius:14px;box-shadow:none;overflow:hidden}
.pipeline-flow .release-stage.stage-card{cursor:pointer}
.pipeline-flow .release-stage.stage-card:hover{border-color:#c3cad6}
.pipeline-flow .release-stage.stage-card:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
.stage-icon{grid-area:icon;display:grid;place-items:center;width:40px;height:40px;border-radius:10px;background:#eef1f5;color:#3b4a63}
.stage-icon svg{width:22px;height:22px}
.workflow-child .stage-icon{background:#e2eafb;color:#2754c5}
.pipeline-flow .release-stage>h3{grid-area:title;margin:0;font-size:15px;font-weight:600;color:#1e293b;min-width:0;overflow-wrap:anywhere}
.pipeline-flow .release-stage:not(:has(>.workflow-detail))>h3{grid-row:1/3}
.pipeline-flow .release-stage>.status{grid-area:status;justify-self:end;align-self:center}
.pipeline-flow .release-stage>.workflow-detail{grid-area:detail;margin:0;color:#64748b;font-size:12px}
.pipeline-flow .release-stage>.workflow-detail+.workflow-detail{grid-column:2/-1;grid-row:auto}
.pipeline-flow .stage-card>.stage-body{grid-column:1/-1;grid-row:auto;display:flex;flex-direction:column;align-items:flex-start;gap:10px;margin-top:12px;padding-top:12px;border-top:1px solid #e5e9f0;cursor:default;min-width:0}
.pipeline-flow .stage-card>.stage-body[hidden]{display:none}
.pipeline-flow .stage-card>.stage-body>*{max-width:100%}
.pipeline-flow .workflow-children{padding-left:44px;box-sizing:border-box}
.pipeline-flow .workflow-children>.workflow-child{margin-top:8px;overflow:visible}
.pipeline-flow .workflow-children>.workflow-child:before{content:"";position:absolute;left:-13px;top:-9px;width:12px;height:calc(50% + 9px);border-left:1px solid #b8c0cc;border-bottom:1px solid #b8c0cc;border-bottom-left-radius:8px}
.pipeline-flow .step-connector{display:block;align-self:flex-start;width:1px;height:8px;min-width:0;min-height:0;margin:0 0 0 32px;padding:0;border:0;border-radius:0;background:#b8c0cc;font-size:0}
.pipeline-flow .step-gate{position:relative;display:flex;align-items:center;gap:8px;align-self:flex-start;padding:12px 0 12px 15px}
.pipeline-flow .step-gate:before,.pipeline-flow .step-gate:after{content:"";position:absolute;left:32px;width:1px;height:10px;background:#b8c0cc}
.pipeline-flow .step-gate:before{top:0}.pipeline-flow .step-gate:after{bottom:0}
.pipeline-flow .gate-arrow{font-size:13px;line-height:1;font-weight:600;color:#94a3b8}
.pipeline-flow .step-gate.approval .gate-arrow{color:#1e293b}
.pipeline-flow .gate-pill{display:inline-block;margin:0;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.3}
.pipeline-flow .gate-pill.paused{background:#fef3c7;color:#92400e}
.pipeline-flow .gate-pill.approval{border:1px solid #1e293b;background:#1e293b;color:#fff;cursor:pointer}
.pipeline-flow .gate-pill.approval:hover{background:#0f172a}
.pipeline-flow .gate-pill.approval:disabled{opacity:.5;cursor:default}
.pipeline-flow .platform-branches{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px;width:100%;padding:0}
.pipeline-flow .platform-branches>.platform-lane,.pipeline-flow .platform-branches>.release-workflow,.pipeline-flow .parallel-group{width:100%;max-width:none;border:0;background:none;padding:0;box-shadow:none}
.pipeline-flow .platform-lane>.platform-name{align-self:flex-start;margin:0 0 8px 2px;padding:0;background:none;color:#64748b;font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
.pipeline-flow .release-stage.is-running:after{display:none}
@media(max-width:700px){.pipeline-flow.pipeline-flow{padding:12px;border-radius:18px}.pipeline-flow .workflow-children{padding-left:28px}}
`;

export const pipelineRegistrationStyle = `
.pipeline-registration{width:min(520px,calc(100% - 32px));border:1px solid #d1d5db;border-radius:12px;padding:24px;color:inherit;background:var(--surface,#fff)}
.pipeline-registration::backdrop{background:rgb(0 0 0 / .35)}
.pipeline-registration form{display:flex;flex-wrap:wrap;gap:12px}
.pipeline-registration h2,.pipeline-registration p,.pipeline-registration label{width:100%;margin:0}
.pipeline-registration label{display:flex;flex-direction:column;gap:6px}
.pipeline-registration input,.pipeline-registration select{font:inherit;padding:10px;border:1px solid #d1d5db;border-radius:6px;min-width:0;background:inherit;color:inherit}
.pipeline-registration button{margin-top:8px}
.pipeline-preview{grid-column:1/-1;min-width:0;display:grid;gap:6px;overflow-x:auto;padding-bottom:2px}
.preview-line{display:flex;align-items:flex-start;width:max-content;gap:10px}
.preview-line:empty{display:none}
.preview-node{display:flex;flex-direction:column;align-items:center;gap:3px;width:72px;position:relative;text-align:center}
.preview-node+.preview-node:before{content:'';position:absolute;right:calc(50% + 14px);top:10px;width:54px;border-top:1px solid var(--line)}
.preview-node .stage-icon{position:static;margin:0;width:22px;height:22px;display:grid;place-items:center;border-radius:5px;background:var(--bg);color:var(--muted)}
.preview-node svg{width:14px;height:14px}
.preview-node small,.preview-lane{font-size:10px;line-height:1.25;color:var(--muted);overflow-wrap:break-word}
.preview-lane{align-self:center}
#pipeline-device-status:empty{display:none}
#pipeline-device-status{font-size:13px;color:#925c00;overflow-wrap:anywhere}
`;
