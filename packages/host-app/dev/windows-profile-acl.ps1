$ErrorActionPreference='Stop'
$r=[Console]::In.ReadLine()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'pipe,root' -or $r.pipe -cnotmatch '^aglit-development-acl-[a-f0-9-]{36}$' -or ![IO.Path]::IsPathRooted($r.root)){exit 1}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$security=[IO.Pipes.PipeSecurity]::new();$security.SetOwner($sid);$security.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($who,[IO.Pipes.PipeAccessRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))}
$pipe=[IO.Pipes.NamedPipeServerStream]::new($r.pipe,[IO.Pipes.PipeDirection]::InOut,1,[IO.Pipes.PipeTransmissionMode]::Byte,[IO.Pipes.PipeOptions]::None,4096,4096,$security)
try{
 [Console]::Out.WriteLine('ready');[Console]::Out.Flush();$pipe.WaitForConnection()
 $reader=[IO.StreamReader]::new($pipe,[Text.UTF8Encoding]::new($false,$true),$false,4096,$true)
 $writer=[IO.StreamWriter]::new($pipe,[Text.UTF8Encoding]::new($false),4096,$true);$writer.AutoFlush=$true
 while($true){
  $line=$reader.ReadLine();if($null -eq $line){break};$ok=$false
  try{
   if($line.Length -gt 4096){throw 'Bounded private directory required'}
   $q=$line|ConvertFrom-Json
   if((@($q.PSObject.Properties.Name)-join ',') -cne 'path' -or $q.path -isnot [string] -or !($q.path -ieq $r.root -or $q.path.StartsWith($r.root+'\',[StringComparison]::OrdinalIgnoreCase))){throw 'Original development directory required'}
   $item=[IO.DirectoryInfo]::new($q.path)
   if(!$item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original private directory required'}
   $acl=[IO.Directory]::GetAccessControl($q.path)
   if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original owner required'}
   foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private access required'}}
   $ok=$true
  }catch{}
  $writer.WriteLine($(if($ok){'1'}else{'0'}))
 }
}finally{$pipe.Dispose()}
