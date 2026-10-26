# Recognize only this development adapter's mounted original generated answer.
function TestOpenVmmGeneratedAnswer([string]$cached,[string]$hardware){
 $volumes=@(Get-Volume|Where-Object {$_.FileSystemLabel -ceq 'AGLIT_OPENVMM' -and $_.DriveLetter})
 if($volumes.Count -ne 1){return $false}
 $drive=$volumes[0].DriveLetter+':\'
 if([IO.File]::ReadAllText($drive+'VMID.TXT').Trim() -cne $hardware){return $false}
 $documents=@()
 foreach($text in @([IO.File]::ReadAllText($drive+'AUTOUNATTEND.XML'),$cached)){
  $settings=[Xml.XmlReaderSettings]::new();$settings.DtdProcessing='Prohibit';$settings.XmlResolver=$null
  $reader=[Xml.XmlReader]::Create([IO.StringReader]::new($text),$settings)
  try{$xml=[Xml.XmlDocument]::new();$xml.XmlResolver=$null;$xml.Load($reader)}finally{$reader.Dispose()}
  foreach($comment in @($xml.SelectNodes('//comment()'))){$null=$comment.ParentNode.RemoveChild($comment)}
  $documents+=,$xml
 }
 $ns=[Xml.XmlNamespaceManager]::new($documents[0].NameTable);$ns.AddNamespace('u','urn:schemas-microsoft-com:unattend')
 $commands=@($documents[0].SelectNodes('//u:FirstLogonCommands/u:SynchronousCommand/u:CommandLine',$ns))
 if($commands.Count -ne 1){return $false}
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$commandHash=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($commands[0].InnerText)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($commandHash -cne '75867f51d474e731c84e37e2440c96d0683bc0914e7b534c61b0d118b9987034'){return $false}
 foreach($attribute in @($documents[1].SelectNodes('/u:unattend/u:settings/@wasPassProcessed',$ns))){
  if($attribute.Value -cne 'true'){return $false};$null=$attribute.OwnerElement.RemoveAttributeNode($attribute)
 }
 $expected=@($documents[0].SelectNodes('//u:Password',$ns));$actual=@($documents[1].SelectNodes('//u:Password',$ns))
 if($expected.Count -ne 2 -or $actual.Count -ne 2){return $false}
 for($i=0;$i -lt 2;$i++){if($actual[$i].InnerXml -cne '*SENSITIVE*DATA*DELETED*'){return $false};$actual[$i].RemoveAll();$expected[$i].RemoveAll()}
 return $documents[0].DocumentElement.OuterXml -ceq $documents[1].DocumentElement.OuterXml
}
