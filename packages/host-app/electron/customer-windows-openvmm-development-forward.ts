import {customerWindowsDevelopmentForwardGuestProgram,customerWindowsDevelopmentForwardNodeProgram} from './customer-windows-development-forward';

/** Preserve the common owner/node admission and protocol; only OpenVMM inherits
 * its original SSH byte streams instead of pumping them through PowerShell. */
export function openVmmDevelopmentForwardProgram():string {
 const boundary=' $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node';
 const index=customerWindowsDevelopmentForwardGuestProgram.indexOf(boundary);
 if(index<0||!customerWindowsDevelopmentForwardNodeProgram.includes("process.stdin.setEncoding('utf8');"))throw Error('Known source relay boundary required');
 const bootstrap=String.raw`
try{
 const file=process.env.AGLIT_OPENVMM_SOURCE_SCOPE,hash=process.env.AGLIT_OPENVMM_SOURCE_SCOPE_SHA256;
 const parent=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile');
 if(typeof file!=='string'||!/^openvmm-source-scope-[a-f0-9-]{36}\.json$/.test(path.basename(file))||path.dirname(file).toLowerCase()!==parent.toLowerCase()||typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))throw Error();
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>8192||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error();
 const bytes=fs.readFileSync(file);
 if(crypto.createHash('sha256').update(bytes).digest('hex')!==hash)throw Error();
 frame(JSON.parse(bytes.toString('utf8')));bytes.fill(0);
 delete process.env.AGLIT_OPENVMM_SOURCE_SCOPE;delete process.env.AGLIT_OPENVMM_SOURCE_SCOPE_SHA256;
 process.stderr.write('OpenVmmSourceStage=scope-ready\n');
}catch{process.stderr.write('OpenVmmSourceFailure=Error:0\n');process.exit(1);}
process.on('uncaughtException',()=>{process.stderr.write('OpenVmmSourceFailure=Error:0\n');stop();process.exitCode=1;});
process.on('unhandledRejection',()=>{process.stderr.write('OpenVmmSourceFailure=Error:0\n');stop();process.exitCode=1;});
`;
 const node=customerWindowsDevelopmentForwardNodeProgram.replace("process.stdin.setEncoding('utf8');",bootstrap+"process.stdin.setEncoding('utf8');");
 const encoded=Buffer.from(node).toString('base64');if(encoded.length>30000)throw Error('Bounded native source relay required');
 return customerWindowsDevelopmentForwardGuestProgram.slice(0,index).replace('$child=$null','$scopeFile=$null;$scopeHash=$null;$child=$null')+String.raw`
 $profile=Join-Path $root 'profile'
 $scopeFile=Join-Path $profile ('openvmm-source-scope-'+[guid]::NewGuid().ToString()+'.json')
 $scopeBytes=[Text.UTF8Encoding]::new($false).GetBytes((@{owner=$owner;sourceSessionId=$r.sourceSessionId}|ConvertTo-Json -Depth 5 -Compress))
 [AglitPrivateGuestFile]::WritePrivate($scopeFile,$sid,$scopeBytes)
 $hasher=[Security.Cryptography.SHA256]::Create();try{$scopeHash=([BitConverter]::ToString($hasher.ComputeHash($scopeBytes))).Replace('-','').ToLowerInvariant()}finally{$hasher.Dispose();[Array]::Clear($scopeBytes,0,$scopeBytes.Length)}
 [Console]::Error.WriteLine('OpenVmmSourceStage=admitted')
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node
 $info.Arguments='-e "eval(Buffer.from(''__SOURCE_NODE__'',''base64'').toString(''utf8''))"'
 $info.UseShellExecute=$false;$info.CreateNoWindow=$true
 $info.RedirectStandardInput=$false;$info.RedirectStandardOutput=$false;$info.RedirectStandardError=$true
 $info.EnvironmentVariables.Clear()
 foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE')){if([Environment]::GetEnvironmentVariable($name)){$info.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
 $info.EnvironmentVariables['AGLIT_OPENVMM_SOURCE_SCOPE']=$scopeFile;$info.EnvironmentVariables['AGLIT_OPENVMM_SOURCE_SCOPE_SHA256']=$scopeHash
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info
 if(!$child.Start()){throw 'Original direct source relay unavailable'}
 $errors=$child.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
 [Console]::Error.WriteLine('OpenVmmSourceStage=node-started')
 while(!$child.WaitForExit(100)){}
 if(!$errors.Wait(5000)-or$child.ExitCode-ne0){throw 'Original source relay closure unconfirmed'}
}catch{[Console]::Error.WriteLine('OpenVmmSourceFailure='+$_.Exception.GetType().Name+':'+$_.InvocationInfo.ScriptLineNumber);throw 'Original source relay failed'}
finally{
 if($child){if(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Owned source relay remains open'}};$child.Dispose()}
 if($scopeFile -and [AglitPrivateGuestFile]::Exists($scopeFile)){$bytes=[AglitPrivateGuestFile]::ReadPrivate($scopeFile,$sid,8192);$hash=[Security.Cryptography.SHA256]::Create();try{$actual=([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose();[Array]::Clear($bytes,0,$bytes.Length)};if($actual-cne$scopeHash){throw 'Owned source scope changed; preserved'};Remove-Item -LiteralPath $scopeFile}
}
`.replace('__SOURCE_NODE__',encoded);
}
