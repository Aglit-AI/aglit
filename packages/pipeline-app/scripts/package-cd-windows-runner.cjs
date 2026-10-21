'use strict';

// Construct the original task script; native invocation remains with callers.
function windowsRunner(data) {
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64');
  return `$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')) | ConvertFrom-Json
$env:PATH = $data.path
Set-Location -LiteralPath $data.cwd
& $data.node $data.runner --config $data.config *>> $data.log
exit $LASTEXITCODE
`;
}

module.exports={windowsRunner};
