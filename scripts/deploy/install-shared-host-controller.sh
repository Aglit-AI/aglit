#!/bin/sh
# Install an admitted signed host DMG locally. No VM/bootstrap/remote-access operation.
set +x
set +a
set -eu
installer= manifest= source= expected= target= expectedDevice= expectedKey= historyPlan= verifyOnly=0; currentFactory=0; launch=0; inspectHistory=0
while [ "$#" -gt 0 ]; do
 case "$1" in
  --current-factory) currentFactory=1; shift; continue;;
  --verify-installed) verifyOnly=1; shift; continue;;
  --inspect-history) [ "$inspectHistory" = 0 ] || exit 2; inspectHistory=1; shift; continue;;
  --launch) [ "$launch" = 0 ] || exit 2; launch=1; shift; continue;;
  --installer|--manifest|--source|--sha256|--target|--expected-device-id|--expected-public-key|--history-plan) option=$1; [ "$#" -ge 2 ] || exit 2; value=$2; shift 2;;
  *) echo 'Unknown shared host installer option' >&2; exit 2;;
 esac
 case "$option" in --installer) installer=$value;; --manifest) manifest=$value;; --source) source=$value;; --sha256) expected=$value;; --target) target=$value;; --expected-device-id) expectedDevice=$value;; --expected-public-key) expectedKey=$value;; --history-plan) [ -z "$historyPlan" ] || exit 2; historyPlan=$value;; esac
done
fail(){ echo "$1" >&2; exit 1; }
# This helper uses macOS' existing Perl/core modules and native tools only.
# It never adopts an older stage: retirement receives this invocation's mktemp.
host_storage(){
 /usr/bin/perl - "$@" <<'AGLIT_HOST_STORAGE_PERL'
use strict;use warnings;use Fcntl qw(O_RDONLY O_WRONLY O_CREAT O_EXCL O_NOFOLLOW O_SYMLINK O_NONBLOCK);use Digest::SHA qw(sha256_hex sha512_hex);use JSON::PP;use IO::Handle;use IPC::Open3;use IO::Select;use Symbol qw(gensym);use Time::HiRes qw(time);use POSIX qw(:sys_wait_h);
my($mode,@args)=@ARGV;my$end=time()+180;my$uid=$<;my$json=JSON::PP->new->canonical(1);my$entries=0;
sub need{die "$_[1]\n" unless $_[0]}sub bounded{need(time()<$end,'Host storage operation timed out; preserve payload')}
sub native{
 my(@a)=@_;bounded();my$err=gensym;my($in,$out);my$pid=open3($in,$out,$err,@a);close$in;my$sel=IO::Select->new($out,$err);my%v=(fileno($out)=>'',fileno($err)=>'');my$error;my$status;
 eval{while($sel->count){bounded();my@ready=$sel->can_read(.1);for my$f(@ready){my$n=sysread($f,my$b,65536);need(defined$n,'Native storage inventory read failed');if(!$n){$sel->remove($f);next}$v{fileno($f)}.=$b;need(length($v{fileno($out)})+length($v{fileno($err)})<=67108864,'Native storage inventory exceeds bound')}}while(waitpid($pid,WNOHANG)==0){bounded();select undef,undef,undef,.02}$status=$?;1}or$error=$@;
 if($error){kill 'KILL',$pid;waitpid($pid,0)}my($stdout,$stderr)=($v{fileno($out)},$v{fileno($err)});close$out;close$err;die$error if$error;need($status==0&&!length($stderr),'Complete successful native storage inventory required');return$stdout;
}
sub st{my($f)=@_;my@a=Time::HiRes::stat($f);need(@a==13,'Held native identity unavailable');$a[8]=0;$a[11]=0;$a[12]=0;return\@a}
sub lst{my($p)=@_;my@a=Time::HiRes::lstat($p);need(@a==13,'Native entry unavailable');$a[8]=0;$a[11]=0;$a[12]=0;return\@a}
sub same{my($a,$b)=@_;return$json->encode($a)eq$json->encode($b)}
sub dir{
 my($p,$private,$readOnly)=@_;my$l=lst($p);need(($l->[2]&0170000)==0040000&&($readOnly||(($l->[4]==$uid||(!$private&&$l->[4]==0))&&!($l->[2]&($private?077:022)))),'Original owned directory required');
 # Darwin Perl cannot opendir /dev/fd aliases. Bind both native descriptors and
 # recheck the named lstat; a symlink or inode substitution fails before use.
 sysopen(my$held,$p,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)or die"No-follow directory open refused\n";need(same(st($held),$l),'No-follow directory changed while opening');
 opendir(my$d,$p)or die"Original directory enumeration refused\n";need(same(st($d),st($held))&&same(st($held),lst($p)),'Named directory changed after descriptor open');close$held;return$d;
}
sub syncdir{my($d)=@_;chdir($d)or die"Directory sync binding refused\n";sysopen(my$f,'.',O_RDONLY|O_NOFOLLOW)or die"Directory sync open refused\n";need(same(st($f),st($d)),'Directory sync identity changed');$f->sync or die"Native directory sync unavailable\n";close$f}
sub members{my($d)=@_;rewinddir$d;my@names=grep{$_ ne'.'&&$_ ne'..'}readdir$d;need(@names<=10000,'Directory membership exceeds bound');for(@names){need(!m{/|\0|\n|\r},'Unknown native member protected')}return sort@names}
sub leaf{
 my($name,$readOnly)=@_;my$l=lst($name);my$type=$l->[2]&0170000;need(($type==0100000||$type==0120000)&&($readOnly||($l->[4]==$uid&&$l->[3]==1)),'Unknown/shared native app member protected');sysopen(my$f,$name,O_RDONLY|O_NONBLOCK|($type==0120000?O_SYMLINK:O_NOFOLLOW))or die"No-follow app member open refused\n";need(same(st($f),$l),'App member changed while opening');return($f,$l,$type);
}
sub attributes{
 my($name,$identity)=@_;my$n=native('/usr/bin/stat','-f','%i:%B:%f',$name);need($n=~/\A([0-9]+):([0-9]+):0\n\z/&&$1==$identity->[1],'Flagged/unknown native app metadata protected');my$birth=$2;my$x=native('/usr/bin/xattr','-lsx',$name);need(length($x)<=4194304,'Native app xattrs exceed bound');my$acl=native('/bin/ls','-lde',$name);$acl=~s/\A[^\n]*\n//;need(length($acl)<=65536,'Native app ACL exceeds bound');return[$birth,sha512_hex($x),sha512_hex($acl)];
}
sub hashed{
 my($f)=@_;seek($f,0,0)or die"App hash seek refused\n";my$h=Digest::SHA->new(512);while(1){bounded();my$n=sysread($f,my$b,1048576);need(defined$n,'App hash read refused');last unless$n;$h->add($b)}return$h->hexdigest;
}
sub closed{
 my($root,$outside)=@_;chdir($outside)or die"Native inventory cwd binding refused\n";my$p=native('/bin/ps','-axo','pid=,ppid=,command=','-ww');for(split/\n/,$p){need(/^\s*([0-9]+)\s+([0-9]+)\s+(.+)$/,'Incomplete native process inventory');need($1==$$||index($3,$root)<0,'Native app argument reference protects payload')}
 my$l=native('/usr/sbin/lsof','-nP','-Fpn');my$pid;for(split/\n/,$l){if(/^p([0-9]+)$/){$pid=$1}elsif(/^n(.*)$/){need(defined$pid,'Incomplete native reference owner');my$n=$1;need($pid==$$||!($n eq$root||index($n,$root.'/')==0),'Native cwd/open/mapped reference protects payload')}}
}
sub walk{
 my($root,$callback,$readOnly)=@_;my$base=dir($root,0,$readOnly);my$treeDevice=st($base)->[0];my$visit;$visit=sub{
  my($d,$relative,$depth)=@_;need($depth<=40,'App depth exceeds bound');chdir($d)or die"Held app directory binding refused\n";my$id=st($d);need($id->[0]==$treeDevice,'Nested native app filesystem protects payload');$callback->($relative,'directory',$id,$d,'.');for my$name(members($d)){bounded();need(++$entries<=20000,'App membership exceeds bound');chdir($d)or die"Held app directory binding refused\n";my$l=lst($name);need($l->[0]==$treeDevice,'Nested native app filesystem protects payload');my$rel=$relative eq'.'?$name:$relative.'/'.$name;
   if(($l->[2]&0170000)==0040000){my$child=dir($name,0,$readOnly);$visit->($child,$rel,$depth+1);closedir$child}else{my($f,$s,$type)=leaf($name,$readOnly);need($s->[0]==$treeDevice,'Nested native app filesystem protects payload');$callback->($rel,$type==0120000?'symlink':'file',$s,$f,$name);close$f}
  }
 };$visit->($base,'.',0);closedir$base;
}
sub private_write{
 my($path,$value)=@_;my$raw=$json->encode($value)."\n";need(length($raw)<=8388608,'Private custody evidence exceeds bound');sysopen(my$f,$path,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0600)or die"Exclusive private evidence creation refused\n";print {$f} $raw or die"Private evidence write refused\n";$f->sync or die"Durable private evidence unavailable\n";close$f;my($parent)=$path=~m{\A(.+)/[^/]+\z};my$d=dir($parent,1);syncdir($d);closedir$d;return sha256_hex($raw);
}
sub owner_process{
 my($pid)=@_;need($pid=~/\A[1-9][0-9]{0,8}\z/,'Original installer owner PID required');my$p=native('/bin/ps','-p',$pid,'-o','uid=','-o','lstart=');need($p=~/\A\s*([0-9]+)\s+(.+)\n\z/&&$1==$uid,'Original native installer owner unavailable');my$start=sha256_hex($p);my$ancestor=getppid();my$found=0;
 for(1..8){if($ancestor==$pid){$found=1;last}my$q=native('/bin/ps','-p',$ancestor,'-o','ppid=');need($q=~/\A\s*([0-9]+)\s*\z/&&$1>1,'Original installer ancestry unavailable');$ancestor=$1}need($found,'Caller is not the original native installer ancestor');return$start;
}
sub invariant{my($s)=@_;return[$s->[0],$s->[1],$s->[2],$s->[4],$s->[5]]}
# Read-only historical reconciliation. A quiescent old app acknowledgement is
# never an original installer/descendant terminal receipt. Preserve the exact
# native evidence, keep the cap, and require authoritative closure separately.
if($mode eq'history-inspect'||$mode eq'history-plan-validate'){
 my($parent,$current,$source,$installer,$enrollment,$planFile)=@args;
 need($source=~/\A[a-f0-9]{40}\z/&&$installer=~/\A[a-f0-9]{64}\z/&&$enrollment=~/\A[a-f0-9]{64}\z/,'Exact history inspection bindings required');
 need($current eq$parent.'/Aglit AI.app','Fixed installed Host required');
 my@recordHolds;sub record{
  my($p,$private)=@_;my($f,$s,$type)=leaf($p);need($type==0100000&&$s->[7]>0&&$s->[7]<=16384&&(!$private||!($s->[2]&077)),'Bounded original history record required');
  my$raw='';while(length($raw)<=$s->[7]){bounded();my$n=sysread($f,my$b,16385);need(defined$n,'History record read refused');last unless$n;$raw.=$b}
  need(length($raw)==$s->[7]&&same(st($f),$s)&&same(lst($p),$s),'Original history record changed');push@recordHolds,[$p,$f,$s];return($json->decode($raw),sha256_hex($raw),$s);
 }
 need(defined$planFile&&$planFile=~m{\A/[^\r\n\0]+\z},'Exact private historical plan required');my($plan,$planHash,$planIdentity)=record($planFile,1);
 need(join(',',sort keys%$plan)eq'candidateSource,enrollmentSha256,installerSha256,kind,ownerRecordSha256,stages,target'&&$plan->{kind}eq'aglit-host-installer-history-plan-v1'&&$plan->{target}eq$current&&$plan->{candidateSource}eq$source&&$plan->{installerSha256}eq$installer&&$plan->{enrollmentSha256}eq$enrollment&&$plan->{ownerRecordSha256}=~/\A[a-f0-9]{64}\z/&&ref($plan->{stages})eq'ARRAY'&&@{$plan->{stages}}>0&&@{$plan->{stages}}<=16,'Closed bound historical plan required');
 my%planned;for my$item(@{$plan->{stages}}){need(ref($item)eq'HASH'&&join(',',sort keys%$item)eq'ackSha256,entrySha256,path,payload,stageIdentity'&&$item->{path}=~m{\A\Q$parent\E/\.aglit-host-install\.[A-Za-z0-9]{8}\z}&&$item->{payload}=~/\A(?:previous|candidate)\.app\z/&&$item->{entrySha256}=~/\A[a-f0-9]{64}\z/&&$item->{ackSha256}=~/\A[a-f0-9]{64}\z/&&ref($item->{stageIdentity})eq'ARRAY'&&@{$item->{stageIdentity}}==5&&!scalar(grep{ref($_)||!defined($_)||!/\A[0-9]+\z/}@{$item->{stageIdentity}}),'Closed exact historical payload required');need(!$planned{$item->{path}.'/'.$item->{payload}}++,'Duplicate historical payload refused')}
 if($mode eq'history-plan-validate'){for my$held(@recordHolds){close$held->[1]}exit 0}
 my$parentHeld=dir($parent,0);my$currentHeld=dir($current,0);my$parentIdentity=invariant(st($parentHeld));my$currentIdentity=invariant(st($currentHeld));
 my$requirement='=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"';
 my$ownerFile=$ENV{HOME}.'/Library/Application Support/Aglit Customer Host/managed-update-owner.json';my($owner,$ownerHash,$ownerIdentity)=record($ownerFile,1);need($ownerHash eq$plan->{ownerRecordSha256},'Original current native owner record differs from plan');
 need(join(',',sort keys%$owner)eq'capability,endpoint,executable,installedSource,instanceId,kind,owner,pid'&&$owner->{kind}eq'aglit-host-update-owner-v1'&&$owner->{installedSource}=~/\A[a-f0-9]{40}\z/&&$owner->{instanceId}=~/\A[a-f0-9-]{36}\z/&&join(',',keys%{$owner->{owner}})eq'uid'&&$owner->{owner}{uid}==$uid,'Original current native Host owner required');
 need($owner->{executable}eq$current.'/Contents/MacOS/Aglit AI'&&$owner->{pid}=~/\A[1-9][0-9]{0,8}\z/,'Exact current native Host executable required');
 native('/usr/bin/codesign','--verify','--deep','--strict','--all-architectures','-R',$requirement,$current);
 my$currentSource=native('/usr/bin/plutil','-extract','sourceCommit','raw','-o','-',$current.'/Contents/Resources/customer-host-entry.json');need($currentSource eq$owner->{installedSource}."\n",'Current native owner source differs');
 my$process=native('/bin/ps','-ww','-p',$owner->{pid},'-o','uid=','-o','lstart=','-o','comm=');need($process=~/\A\s*([0-9]+)\s+(.+)\n\z/&&$1==$uid&&index($process,$owner->{executable}."\n")>=0,'Current native Host process binding unavailable');
 need($owner->{endpoint}=~m{\A/private/tmp/aglit-host-update-[A-Za-z0-9_-]+/owner\.sock\z},'Fixed native Host socket required');
 my$socketParent=$owner->{endpoint};$socketParent=~s{/owner\.sock\z}{};my$socketDirectory=dir($socketParent,1);my$socket=lst($owner->{endpoint});need(($socket->[2]&0170000)==0140000&&$socket->[4]==$uid,'Current private native Host socket unavailable');
 my$sockets=native('/usr/sbin/lsof','-a','-p',$owner->{pid},'-U','-Fpn');need(index($sockets,"n".$owner->{endpoint}."\n")>=0,'Current native Host socket ownership unavailable');
 my@stages;chdir$parentHeld or die"Historical parent binding refused\n";
 for my$item(@{$plan->{stages}}){
  my$stage=$item->{path};my$held=dir($stage,1);my$id=invariant(st($held));need(same($id,$item->{stageIdentity}),'Historical stage differs from plan');
  my$payload=$item->{payload};{
   my$app=$stage.'/'.$payload;my$appHeld=dir($app,0);native('/usr/bin/codesign','--verify','--deep','--strict','--all-architectures','-R',$requirement,$app);
   my($entry,$entryHash)=record($app.'/Contents/Resources/customer-host-entry.json',0);need($entryHash eq$item->{entrySha256}&&$entry->{kind}eq'aglit-customer-controller-entry-v1'&&$entry->{buildFlavor}eq'managed-existing-vm'&&$entry->{sourceCommit}=~/\A[a-f0-9]{40}\z/,'Historical signed managed entry required');
   my($ack,$ackHash)=record($stage.'/update-ack.json',0);need(join(',',sort keys%$ack)eq'installedSource,instanceId,kind,pid,requestId,status'&&$ack->{kind}eq'aglit-host-update-ack-v1'&&$ack->{status}eq'quiescent'&&$ack->{installedSource}=~/\A[a-f0-9]{40}\z/&&$ack->{pid}=~/\A[1-9][0-9]{0,8}\z/&&$ack->{instanceId}=~/\A[a-f0-9-]{36}\z/&&$ack->{requestId}=~/\A[a-f0-9-]{36}\z/,'Closed historical native acknowledgement required');
   need($ackHash eq$item->{ackSha256}&&($payload ne'previous.app'||$ack->{installedSource}eq$entry->{sourceCommit}),'Historical previous app or acknowledgement differs from plan');
   need(same(invariant(lst($stage)),$id),'Historical stage identity changed');
   push@stages,{path=>$stage,payload=>$payload,entrySha256=>$entryHash,payloadSource=>$entry->{sourceCommit},ackSha256=>$ackHash,ackSource=>$ack->{installedSource},ackPid=>0+$ack->{pid},ackInstanceId=>$ack->{instanceId},ackRequestId=>$ack->{requestId},stageIdentity=>$id,historicalDescendantClosureVerified=>JSON::PP::false};closedir$appHeld;
  }
  closedir$held;
 }
 need(@stages>0,'No historical payloads require reconciliation');
 need(same(lst($ownerFile),$ownerIdentity)&&same(lst($planFile),$planIdentity)&&same(invariant(lst($parent)),$parentIdentity)&&same(invariant(lst($current)),$currentIdentity),'Original history inspection bindings changed');
 my$last=native('/bin/ps','-ww','-p',$owner->{pid},'-o','uid=','-o','lstart=','-o','comm=');need($last eq$process,'Current native Host occurrence changed');
 for my$held(@recordHolds){need(same(st($held->[1]),$held->[2])&&same(lst($held->[0]),$held->[2]),'Held original history record changed');close$held->[1]}
 print$json->encode({kind=>'aglit-host-installer-history-v1',disposition=>'held',reason=>'historical-owner-closure-unavailable',target=>$current,candidateSource=>$source,installerSha256=>$installer,enrollmentSha256=>$enrollment,currentOwner=>{sourceCommit=>$owner->{installedSource},pid=>0+$owner->{pid},instanceId=>$owner->{instanceId},recordSha256=>$ownerHash,nativeStartSha256=>sha256_hex($process)},stages=>\@stages,payloadsChanged=>JSON::PP::false})."\n";
 closedir$socketDirectory;closedir$currentHeld;closedir$parentHeld;exit 75;
}
if($mode eq'lease-acquire'||$mode eq'lease-release'){
 my($parent,$pid,$source,$installer,$token)=@args;need($source=~/\A[a-f0-9]{40}\z/&&$installer=~/\A[a-f0-9]{64}\z/,'Exact original installer source/hash required');my$start=owner_process($pid);my$p=dir($parent,0);my$parentIdentity=invariant(st($p));my$path=$parent.'/.aglit-host-install.lease';chdir$p or die"Installer lease parent binding refused\n";
 if($mode eq'lease-acquire'){
  mkdir('.aglit-host-install.lease',0700)or die"Host installer parent lease is occupied or unknown; reconcile its original owner without removing or replaying it: $path\n";my$l=dir('.aglit-host-install.lease',1);need(st($l)->[0]==st($p)->[0]&&same(invariant(lst($parent)),$parentIdentity),'Installer parent lease filesystem changed');chdir$l or die"Installer lease binding refused\n";my$leaseIdentity=invariant(st($l));my$attrs=attributes('.',st($l));my$owner={kind=>'aglit-host-installer-parent-lease-v1',sourceCommit=>$source,installerSha256=>$installer,parent=>$parent,parentIdentity=>$parentIdentity,leaseIdentity=>$leaseIdentity,leaseNativeAttributes=>$attrs,pid=>0+$pid,uid=>0+$uid,nativeStartSha256=>$start};my$hash=private_write($path.'/owner.json',$owner);syncdir($l);syncdir($p);closedir$l;closedir$p;print"$hash\n";exit 0;
 }
 need(defined$token&&$token=~/\A[a-f0-9]{64}\z/,'Exact original installer lease receipt hash required');my$l=dir('.aglit-host-install.lease',1);chdir$l or die"Original installer lease binding refused\n";my@names=members($l);need(@names==1&&$names[0]eq'owner.json','Unknown installer lease contents protected');sysopen(my$f,'owner.json',O_RDONLY|O_NOFOLLOW|O_NONBLOCK)or die"Original private lease receipt unavailable\n";my$s=st($f);need(($s->[2]&0170000)==0100000&&$s->[4]==$uid&&$s->[3]==1&&!($s->[2]&077)&&$s->[7]>0&&$s->[7]<=16384&&same($s,lst('owner.json')),'Original private lease receipt changed');my$raw='';while(length($raw)<=$s->[7]){my$n=sysread($f,my$part,16385);need(defined$n,'Original lease receipt read refused');last unless$n;$raw.=$part}need(length($raw)==$s->[7]&&sha256_hex($raw)eq$token&&same($s,st($f))&&same($s,lst('owner.json')),'Exact original lease receipt bytes changed');my$o=$json->decode($raw);need($o->{kind}eq'aglit-host-installer-parent-lease-v1'&&$o->{sourceCommit}eq$source&&$o->{installerSha256}eq$installer&&$o->{parent}eq$parent&&same($o->{parentIdentity},$parentIdentity)&&same($o->{leaseIdentity},invariant(st($l)))&&same($o->{leaseNativeAttributes},attributes('.',st($l)))&&$o->{pid}==$pid&&$o->{uid}==$uid&&$o->{nativeStartSha256}eq$start,'Original native installer lease custody changed');
 unlink'owner.json'or die"Exact original lease receipt unlink refused\n";syncdir($l);need(st($f)->[3]==0,'Held original lease receipt unlink unconfirmed');close$f;chdir$p or die"Original lease parent rebound refused\n";need(same(invariant(lst('.aglit-host-install.lease')),invariant(st($l)))&&same(invariant(lst($parent)),$parentIdentity),'Original installer lease path replaced');rmdir'.aglit-host-install.lease'or die"Exact empty original installer lease release refused\n";syncdir($p);closedir$l;closedir$p;exit 0;
}

if($mode eq'admit'){
 my($parent,$allowance)=@args;need(defined$allowance&&$allowance=~/\A[0-9]{1,13}\z/&&$allowance<=1099511627776,'Bounded allocation allowance required');my$p=dir($parent,0);my$count=0;my@pending;chdir$p or die"Application parent binding refused\n";for my$name(members($p)){next unless$name=~/\A\.aglit-host-install\.[A-Za-z0-9]{8}\z/;my$l=lst($name);need(($l->[2]&0170000)==0040000,'Unknown installer stage requires reconciliation');my$s=dir($name,1);chdir$s or die"Stage inventory binding refused\n";for my$n(qw(candidate.app previous.app)){if(lstat$n){$count++;push@pending,$parent.'/'.$name.'/'.$n if@pending<2}}chdir$p or die"Application parent rebound refused\n";closedir$s}
 need($count<2,'Host installer inactive payload limit reached; reconcile these exact inactive payloads before another installation: '.join(', ',@pending));my$df=native('/bin/df','-Pk',$parent);my@lines=grep{length}split/\n/,$df;need(@lines==2&&$lines[1]=~/\A\S+\s+([0-9]+)\s+([0-9]+)\s+([0-9]+)\s+[0-9]+%\s+.+\z/,'Native filesystem capacity unavailable');my($total,$used,$available)=($1,$2,$3);need($total>0&&$used<=$total&&$available<=$total&&$total<=9007199254740991/1024,'Native filesystem capacity invalid');need($available*1024>=10000000000+$allowance+536870912,'Host installer requires 10 GB free plus this payload allowance and 512 MiB before allocation');closedir$p;exit 0;
}
if($mode eq'allowance'){
 my$bytes=0;$entries=0;walk($args[0],sub{my($rel,$kind,$s)=@_;need($s->[7]>=0,'Invalid native app logical length');$bytes+=$kind eq'file'?$s->[7]:4096;need($bytes<=1099511627776,'App allocation allowance exceeds bound')},1);print"$bytes\n";exit 0;
}
need($mode eq'retire','Unknown host storage operation');my($stage,$current,$source,$installer)=@args;need($source=~/\A[a-f0-9]{40}\z/&&$installer=~/\A[a-f0-9]{64}\z/,'Exact successful install identity required');my$outside=dir($stage,1);my$stageIdentity=st($outside);need($stage=~m{\A(?:\Q$ENV{HOME}\E/Applications|/Applications)/\.aglit-host-install\.[A-Za-z0-9]{8}\z},'Only this fresh successful installer stage is eligible');my$root=$stage.'/previous.app';my$receipt=$stage.'/retention-complete.json';my$currentIdentity=lst($current);need(($currentIdentity->[2]&0170000)==0040000,'Current installed app binding unavailable');my$requirement='=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"';
sub current_guard{my$stageNow=lst($stage);need($stageNow->[0]==$stageIdentity->[0]&&$stageNow->[1]==$stageIdentity->[1]&&$stageNow->[2]==$stageIdentity->[2]&&$stageNow->[4]==$stageIdentity->[4]&&$stageNow->[5]==$stageIdentity->[5],'Fresh installer stage binding changed');need(same(lst($current),$currentIdentity),'Current installed app identity changed');native('/usr/bin/codesign','--verify','--deep','--strict','--all-architectures','-R',$requirement,$current);my$p=native('/usr/bin/plutil','-extract','sourceCommit','raw','-o','-',$current.'/Contents/Resources/customer-host-entry.json');need($p eq$source."\n",'Current installed source changed')}
current_guard();private_write($stage.'/installed-complete.json',{kind=>'aglit-host-installed-custody-v1',state=>'installed',sourceCommit=>$source,installerSha256=>$installer,cleanupDisposition=>'pending',historicalDescendantClosureVerified=>JSON::PP::false});chdir$outside or die"Fresh stage binding refused\n";need(!lstat('candidate.app'),'Unexpected candidate payload protected');my$present=lstat('previous.app');if(!$present){private_write($receipt,{kind=>'aglit-host-inactive-app-retention-v1',state=>'complete',installedSource=>$source,installerSha256=>$installer,inactiveAppsRemoved=>0,historicalDescendantClosureVerified=>JSON::PP::false});closedir$outside;exit 0}
closed($root,$outside);native('/usr/bin/codesign','--verify','--deep','--strict','--all-architectures','-R',$requirement,$root);my%frozen;my$originalRoot=dir($root,0);need(st($originalRoot)->[0]==$stageIdentity->[0],'Inactive app must remain on the fresh stage filesystem');closedir$originalRoot;$entries=0;
walk($root,sub{my($rel,$kind,$s,$f,$leaf)=@_;need($s->[4]==$uid,'Unknown app owner protected');my$a=attributes($leaf,$s);my$v={kind=>$kind,identity=>$s,attributes=>$a};$v->{sha512}=hashed($f)if$kind eq'file';$v->{linkText}=readlink($leaf)if$kind eq'symlink';need(same(st($f),$s),'App member changed while frozen');$frozen{$rel}=$v});chdir$outside or die"Fresh stage rebound refused\n";my$snapshot=$stage.'/retention-intent.json';my$intentHash=private_write($snapshot,{kind=>'aglit-host-inactive-app-retirement-intent-v1',sourceCommit=>$source,installerSha256=>$installer,freshStageIdentity=>$stageIdentity,root=>$root,members=>\%frozen,historicalDescendantClosureVerified=>JSON::PP::false});closed($root,$outside);current_guard();
my$journal=$stage.'/retention-journal.jsonl';sysopen(my$j,$journal,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0600)or die"Original private retirement journal unavailable\n";my$journalId=st($j);my$sequence=0;my$chain='0'x64;my$journalHash=Digest::SHA->new(256);
sub journal{my($event,$rel,$v)=@_;need(same(st($j),lst($journal)),'Held retirement journal path changed');my$raw=$json->encode({sequence=>++$sequence,previousSha256=>$chain,event=>$event,relative=>$rel,original=>$v})."\n";print {$j} $raw or die"Retirement intent append refused\n";$j->sync or die"Durable retirement intent unavailable\n";$chain=sha256_hex($raw);$journalHash->add($raw)}
sub fresh_bindings{my$s=lst($stage);my$r=lst($root);my$w=$frozen{'.'}{identity};need($s->[0]==$stageIdentity->[0]&&$s->[1]==$stageIdentity->[1]&&$s->[2]==$stageIdentity->[2]&&$s->[4]==$stageIdentity->[4]&&$s->[5]==$stageIdentity->[5]&&$r->[0]==$stageIdentity->[0]&&$r->[0]==$w->[0]&&$r->[1]==$w->[1]&&$r->[2]==$w->[2]&&$r->[4]==$w->[4]&&$r->[5]==$w->[5],'Original stage/root filesystem or identity changed')}
my$open_parent=sub{my($rel)=@_;fresh_bindings();my@parts=split m{/},$rel;pop@parts;my$d=dir($root,0);my$rootStat=st($d);my$rootWanted=$frozen{'.'}{identity};need($rootStat->[0]==$rootWanted->[0]&&$rootStat->[1]==$rootWanted->[1]&&$rootStat->[2]==$rootWanted->[2]&&$rootStat->[4]==$rootWanted->[4]&&$rootStat->[5]==$rootWanted->[5],'Original retirement root changed');chdir$d or die"Retirement root binding refused\n";my$p='.';for my$name(@parts){my$next=dir($name,0);$p=$p eq'.'?$name:$p.'/'.$name;need(exists$frozen{$p}&&$frozen{$p}{kind}eq'directory','Unknown original ancestor protected');my$s=st($next);my$w=$frozen{$p}{identity};need($s->[0]==$w->[0]&&$s->[1]==$w->[1]&&$s->[2]==$w->[2]&&$s->[4]==$w->[4]&&$s->[5]==$w->[5],'Original ancestor changed');closedir$d;$d=$next;chdir$d or die"Held ancestor binding refused\n"}return$d};my$removed=0;
for my$rel(sort grep{$frozen{$_}{kind}ne'directory'}keys%frozen){bounded();closed($root,$outside)if$removed%32==0;current_guard()if$removed%128==0;my$d=$open_parent->($rel);my($leaf)=$rel=~m{([^/]+)\z};my($f,$s,$type)=leaf($leaf);my$w=$frozen{$rel};need(same($s,$w->{identity})&&same(attributes($leaf,$s),$w->{attributes}),'Original app metadata changed before retirement');need($w->{kind}eq'file'?hashed($f)eq$w->{sha512}:defined(readlink$leaf)&&readlink($leaf)eq$w->{linkText},'Original app bytes or link changed');journal('unlink-intent',$rel,$w);need(same(lst($leaf),st($f))&&same(st($f),$w->{identity}),'Original held app member replaced after intent');unlink$leaf or die"Exact original app unlink refused\n";syncdir($d);need(st($f)->[3]==0,'Held original app unlink unconfirmed');journal('unlink-complete',$rel,undef);close$f;closedir$d;$removed++}
closed($root,$outside);current_guard();my$directoriesRemoved=0;for my$rel(sort{scalar(split m{/},$b)<=>scalar(split m{/},$a)||$b cmp$a}grep{$frozen{$_}{kind}eq'directory'}keys%frozen){fresh_bindings();closed($root,$outside)if$directoriesRemoved%32==0;current_guard()if$directoriesRemoved%128==0;$directoriesRemoved++;my$d=$rel eq'.'?$outside:$open_parent->($rel);chdir$d or die"Empty directory parent binding refused\n";my($name)=$rel eq'.'?('previous.app'):($rel=~m{([^/]+)\z});my$child=dir($name,0);my$s=st($child);my$w=$frozen{$rel};need($s->[0]==$w->{identity}[0]&&$s->[1]==$w->{identity}[1]&&$s->[2]==$w->{identity}[2]&&$s->[4]==$w->{identity}[4]&&$s->[5]==$w->{identity}[5]&&same(attributes($name,$s),$w->{attributes}),'Unknown/changed remaining app directory protected');my@contents=members($child);need(@contents==0,'Unknown remaining app member protected');journal('rmdir-intent',$rel,$w);need(lst($name)->[1]==st($child)->[1],'Original empty app directory replaced');rmdir$name or die"Exact empty app directory removal refused\n";syncdir($d);journal('rmdir-complete',$rel,undef);closedir$child;closedir$d if$rel ne'.'}
chdir$outside or die"Final stage binding refused\n";current_guard();need(!lstat('previous.app')&&!lstat('candidate.app'),'Inactive app remains');$j->sync or die"Retirement journal sync unavailable\n";close$j;private_write($receipt,{kind=>'aglit-host-inactive-app-retention-v1',state=>'complete',installedSource=>$source,installerSha256=>$installer,inactiveAppsRemoved=>1,regularAndSymlinkMembersRemoved=>$removed,directoriesRemoved=>$directoriesRemoved,intentSha256=>$intentHash,journalChainSha256=>$chain,journalSha256=>$journalHash->clone->hexdigest,historicalDescendantClosureVerified=>JSON::PP::false});
# The large original intent is retained only on deferral/interruption. A successful
# exact retirement leaves the small completed receipt and its hash commitments.
for my$p($snapshot,$journal){my$l=lst($p);need(($l->[2]&0170000)==0100000&&$l->[3]==1&&$l->[4]==$uid,'Private completed evidence changed');sysopen(my$f,$p,O_RDONLY|O_NOFOLLOW)or die"Completed evidence open refused\n";need(same(st($f),$l),'Completed evidence changed while opening');my$h=Digest::SHA->new(256);$h->addfile($f);need($h->hexdigest eq($p eq$snapshot?$intentHash:$journalHash->clone->hexdigest),'Completed evidence bytes changed');unlink$p or die"Completed private evidence retirement refused\n";need(st($f)->[3]==0,'Completed evidence unlink unconfirmed');close$f}syncdir($outside);closedir$outside;
AGLIT_HOST_STORAGE_PERL
}

[ "$launch" = 0 ] || { [ "$verifyOnly" = 0 ] && [ "$currentFactory" = 0 ]; } || fail 'Launch requires an original managed installation, not verification or factory handoff'
[ "$inspectHistory" = 0 ] || { [ "$launch" = 0 ] && [ "$verifyOnly" = 0 ] && [ "$currentFactory" = 0 ]; } || fail 'Historical inspection cannot launch, verify or update a factory app'
[ -z "$historyPlan" ] || [ "$inspectHistory" = 1 ] || fail 'A historical plan is supported only for read-only inspection'
[ "$(/usr/bin/uname -s)" = Darwin ] && [ "$(/usr/bin/uname -m)" = arm64 ] || fail 'Apple silicon Mac required'
printf '%s' "$source" | /usr/bin/grep -Eq '^[a-f0-9]{40}$' || fail 'Exact source required'
printf '%s' "$expected" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Exact installer hash required'
[ -n "$installer" ] && [ -n "$manifest" ] || fail 'Installer and manifest required'
case "$installer:$manifest" in *'
'*) fail 'Canonical paths required';; esac
case "$installer" in /*) ;; *) fail 'Absolute installer required';; esac
case "$manifest" in /*) ;; *) fail 'Absolute manifest required';; esac
[ -f "$installer" ] && [ ! -L "$installer" ] && [ -f "$manifest" ] && [ ! -L "$manifest" ] || fail 'Regular installer inputs required'
[ "$(/usr/bin/stat -f %l "$installer")" = 1 ] && [ "$(/usr/bin/stat -f %l "$manifest")" = 1 ] || fail 'Single-link inputs required'
[ "$(/usr/bin/stat -f %z "$manifest")" -le 16384 ] || fail 'Bounded manifest required'
keys=$(/usr/bin/plutil -convert xml1 -o - "$manifest" | /usr/bin/awk '/<key>/{gsub(/.*<key>|<\/key>.*/,"");print}' | /usr/bin/sort | /usr/bin/tr '\n' ',')
[ "$keys" = 'arch,fileName,kind,notarized,platform,sha256,signed,size,sourceCommit,version,' ] || fail 'Closed customer installer manifest required'
readkey(){ /usr/bin/plutil -extract "$1" raw -o - "$manifest"; }
flavor=customer-full; stem=Aglit.Customer
case "$(readkey kind)" in aglit-customer-installer) ;; aglit-managed-host-installer) flavor=managed-existing-vm; stem=Aglit.Managed; [ -n "$expectedDevice" ] && [ -n "$expectedKey" ] || fail 'Managed artifact requires exact original enrollment';; *) fail 'Unknown host installer flavor';; esac
 [ "$(readkey platform)" = mac ] && [ "$(readkey arch)" = arm64 ] && [ "$(readkey signed)" = true ] && [ "$(readkey notarized)" = true ] || fail 'Notarized shared customer installer required'
version=$(readkey version)
printf '%s' "$version" | /usr/bin/grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail 'Pinned version required'
[ "$(readkey sourceCommit)" = "$source" ] && [ "$(readkey sha256)" = "$expected" ] && [ "$(readkey fileName)" = "$stem-$version-mac-arm64.dmg" ] && [ "$(/usr/bin/basename "$installer")" = "$(readkey fileName)" ] || fail 'Installer identity mismatch'
[ "$(/usr/bin/stat -f %z "$installer")" = "$(readkey size)" ] || fail 'Installer size mismatch'
hash(){ /usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{print $1}'; }
if [ "$verifyOnly" = 0 ]; then [ "$(hash "$installer")" = "$expected" ] || fail 'Installer checksum mismatch'; fi
[ -n "$target" ] || target="$HOME/Applications/Aglit AI.app"
case "$target" in "$HOME/Applications/Aglit AI.app"|'/Applications/Aglit AI.app') ;; *) fail 'Use an ordinary Applications installation target';; esac
parent=$(/usr/bin/dirname "$target")
[ ! -L "$parent" ] && [ ! -L "$target" ] || fail 'Application links are not installation targets'
[ -d "$parent" ] || { [ "$inspectHistory" = 0 ] || fail 'Historical inspection requires its existing Applications parent'; /bin/mkdir -m 755 "$parent"; }
[ -w "$parent" ] || fail 'Existing installation permission required'
[ "$(CDPATH= cd -P "$parent" && /bin/pwd -P)" = "$parent" ] || fail 'Canonical Applications parent required'
if [ "$currentFactory" = 1 ]; then [ -d "$target" ] && [ ! -L "$target" ] || fail 'Existing original factory installation required'; fi
# An update must not invoke the old app quit handler: that could stop a guest.
enrollment='/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json'
enrollmentHash= vmConfig= vmHash= enrolledDevice=null enrolledKey=null
if [ -n "$expectedDevice$expectedKey" ]; then
 printf '%s' "$expectedDevice" | /usr/bin/grep -Eq '^[a-f0-9]{16}$' || fail 'Exact enrolled device required'
 printf '%s' "$expectedKey" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Exact enrolled public identity required'
 [ -e "$enrollment" ] || fail 'Original enrolled host required before managed update'
fi
if [ "$currentFactory" = 1 ]; then [ "$flavor" = customer-full ] && [ ! -e "$enrollment" ] || fail 'Separate original factory customer required'; fi
if [ -e "$enrollment" ]; then
 [ -f "$enrollment" ] && [ ! -L "$enrollment" ] || fail 'Original enrollment required'
 [ "$(/usr/bin/stat -f %u "$enrollment")" = 0 ] || fail 'Administrator-owned enrollment required'
 mode=$(/usr/bin/stat -f %Lp "$enrollment"); [ "$((0$mode & 022))" = 0 ] || fail 'Protected enrollment required'
 [ "$(/usr/bin/plutil -extract kind raw -o - "$enrollment")" = aglit-managed-mac-host-enrollment-v1 ] || fail 'Original managed enrollment required'
 actualHost=$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice | /usr/bin/awk -F '"' '/IOPlatformUUID/{print $(NF-1)}')
 [ "$(/usr/bin/plutil -extract physicalHostUuid raw -o - "$enrollment" | /usr/bin/tr '[:lower:]' '[:upper:]')" = "$(printf '%s' "$actualHost" | /usr/bin/tr '[:lower:]' '[:upper:]')" ] || fail 'Original physical host required'
 device=$(/usr/bin/plutil -extract deviceId raw -o - "$enrollment")
 printf '%s' "$device" | /usr/bin/grep -Eq '^[a-f0-9]{16}$' || fail 'Original registered device required'
 publicKey=$(/usr/bin/plutil -extract devicePublicKey raw -o - "$enrollment")
 keyHash=$(printf '%s' "$publicKey" | /usr/bin/openssl pkey -pubin -outform DER 2>/dev/null | /usr/bin/shasum -a 256 | /usr/bin/awk '{print $1}')
 [ "$keyHash" != e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 ] || fail 'Enrolled public key required'
 if [ -n "$expectedDevice" ]; then [ "$device" = "$expectedDevice" ] && [ "$keyHash" = "$expectedKey" ] || fail 'Original registered enrollment differs'; fi
 enrolledDevice=\"$device\"; enrolledKey=\"$keyHash\"
 enrollmentHash=$(hash "$enrollment")
 [ "$(/usr/bin/plutil -extract uid raw -o - "$enrollment")" = "$(/usr/bin/id -u)" ] || fail 'Original enrolled host user required'
 vmId=$(/usr/bin/plutil -extract options.vmId raw -o - "$enrollment")
 printf '%s' "$vmId" | /usr/bin/grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' || fail 'Original VM name required'
 vmDirectory=$(/usr/bin/plutil -extract vmDirectory raw -o - "$enrollment")
 case "$vmDirectory" in /*) ;; *) fail 'Pinned canonical VM directory required';; esac
 aliasDirectory="$HOME/.tart/vms/$vmId"
 actualDirectory=$(CDPATH= cd -P "$aliasDirectory" && /bin/pwd -P)
 [ "$actualDirectory" = "$vmDirectory" ] || fail 'Original Tart alias target changed'
 vmConfig="$vmDirectory/config.json"
 [ -f "$vmConfig" ] && [ ! -L "$vmConfig" ] || fail 'Original VM configuration unavailable'
 vmHash=$(hash "$vmConfig")
 if [ "$inspectHistory" = 1 ]; then
  host_storage history-plan-validate "$parent" "$target" "$source" "$expected" "$enrollmentHash" "$historyPlan" || fail 'Closed historical plan rejected before native inspection'
 fi
 if /usr/bin/plutil -extract vmConfigCanonicalSha256 raw -o - "$enrollment" >/dev/null 2>&1; then
  canonicalPin=$(/usr/bin/plutil -extract vmConfigCanonicalSha256 raw -o - "$enrollment")
  printf '%s' "$canonicalPin" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Original canonical VM pin invalid'
  canonicalFile=$(/usr/bin/mktemp -t aglit-original-vm-config)
  /usr/bin/plutil -convert xml1 -o "$canonicalFile" "$vmConfig" || { /bin/rm -f "$canonicalFile"; fail 'Original VM configuration invalid'; }
  canonicalHash=$(hash "$canonicalFile"); /bin/rm -f "$canonicalFile"
  [ "$canonicalHash" = "$canonicalPin" ] || fail 'Original VM changed; update stopped'
 else
  [ "$vmHash" = "$(/usr/bin/plutil -extract vmConfigSha256 raw -o - "$enrollment")" ] || fail 'Original VM changed; update stopped'
 fi
fi
[ "$launch" = 0 ] || [ -n "$enrollmentHash" ] || fail 'Original enrolled host required for launch'
if [ "$inspectHistory" = 1 ]; then
 [ "$flavor" = managed-existing-vm ] && [ -n "$enrollmentHash" ] || fail 'Historical reconciliation requires the exact original managed enrollment'
 host_storage history-inspect "$parent" "$target" "$source" "$expected" "$enrollmentHash" "$historyPlan"
 exit 75
fi
# Serialize all allocating installers for this Applications parent. Unknown or
# interrupted owners require reconciliation; no invocation reaps a stale lease.
installerLeaseHeld=0; installerLeaseToken=
releaseInstallerLease(){
 if [ "$installerLeaseHeld" = 1 ]; then
  if ! host_storage lease-release "$parent" "$$" "$source" "$expected" "$installerLeaseToken"; then
   printf 'Host installer lease release deferred; original custody retained in %s/.aglit-host-install.lease\n' "$parent" >&2
  fi
  installerLeaseHeld=0
 fi
}
finishBeforeStage(){ status=$?; trap - EXIT HUP INT TERM; releaseInstallerLease; exit "$status"; }
if [ "$verifyOnly" = 0 ]; then
 trap finishBeforeStage EXIT
 trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
 installerLeaseToken=$(host_storage lease-acquire "$parent" "$$" "$source" "$expected") || fail 'Host installer parent lease admission refused'
 printf '%s' "$installerLeaseToken" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Original host installer lease receipt unavailable'
 installerLeaseHeld=1
fi
# Capacity is a current observation, not a reservation. Refuse before allocating
# another payload when deferred/unknown old stages have reached the bounded pool.
if [ "$verifyOnly" = 0 ]; then
 host_storage admit "$parent" "$(readkey size)" || fail 'Host installer storage admission refused before staging'
fi
stage=$(/usr/bin/mktemp -d "$parent/.aglit-host-install.XXXXXXXX")
/bin/chmod 700 "$stage"
mount="$stage/image"; /bin/mkdir -m 700 "$mount"
mounted=0; moved=0; installed=0
factoryProof= factoryHelper= factoryHelperHash= factoryEndpoint= factoryGuardian= factoryVm= factoryConfig= factoryNonce=
finish(){ status=$?; trap - EXIT HUP INT TERM; if [ "$mounted" = 1 ]; then /usr/bin/hdiutil detach "$mount" >/dev/null 2>&1 || :; fi; if [ "$status" -ne 0 ] && [ "$moved" = 1 ] && [ ! -e "$target" ]; then /bin/mv "$stage/previous.app" "$target" || :; fi; releaseInstallerLease; exit "$status"; }
trap finish EXIT
trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
requirement='=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"'
admit(){
 app=$1
 [ -d "$app" ] && [ ! -L "$app" ] || fail 'Shared host application required'
 /usr/bin/codesign --verify --deep --strict --all-architectures -R "$requirement" "$app" >/dev/null 2>&1 || fail 'Apple publisher admission failed'
 /usr/sbin/spctl --assess --type execute --verbose=2 "$app" >"$stage/gatekeeper.txt" 2>&1 || fail 'Gatekeeper admission failed'
 /usr/bin/grep -F 'source=Notarized Developer ID' "$stage/gatekeeper.txt" >/dev/null || fail 'Notarized Developer ID required'
 entry="$app/Contents/Resources/customer-host-entry.json"
 case "$(/usr/bin/plutil -extract kind raw -o - "$entry")" in
  aglit-customer-controller-entry-v1) ;;
  aglit-customer-controller-entry-v2) [ "$flavor" != managed-existing-vm ] && [ "$(/usr/bin/plutil -extract setupSource raw -o - "$entry")" = official-vendor-image ] || fail 'Official vendor setup entry required' ;;
  *) fail 'Actual thin controller entry mismatch' ;;
 esac
 [ "$(/usr/bin/plutil -extract sourceCommit raw -o - "$entry")" = "$source" ] && [ "$(/usr/bin/plutil -extract version raw -o - "$entry")" = "$version" ] || fail 'Actual thin controller source mismatch'
 if [ "$flavor" = managed-existing-vm ]; then [ "$(/usr/bin/plutil -extract buildFlavor raw -o - "$entry")" = managed-existing-vm ] || fail 'Managed artifact entry flavor mismatch'; else ! /usr/bin/plutil -extract buildFlavor raw -o - "$entry" >/dev/null 2>&1 || fail 'Customer artifact entry flavor mismatch'; fi
 [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$version" ] || fail 'Installed bundle version mismatch'
}
factoryInspect(){
 [ -n "$factoryProof" ] || return 0
 [ -f "$factoryHelper" ] && [ ! -L "$factoryHelper" ] && [ "$(hash "$factoryHelper")" = "$factoryHelperHash" ] || fail 'Original fixed native inspector changed'
 /usr/bin/codesign --verify --strict -R '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"' "$factoryHelper" >/dev/null 2>&1 || fail 'Original native inspector publisher unavailable'
 printf '{"kind":"aglit-customer-tart-lifetime-inspect-v1","nonce":"%s","endpoint":"%s","guardianPid":"%s","vmId":"%s","configurationSha256":"%s"}\n' "$factoryNonce" "$factoryEndpoint" "$factoryGuardian" "$factoryVm" "$factoryConfig" | "$factoryHelper" --inspect-update-private > "$stage/factory-observed.json" || fail 'Original native VM remains unresolved; installation held'
 observed(){ /usr/bin/plutil -extract "$1" raw -o - "$stage/factory-observed.json"; }
 [ "$(observed kind)" = aglit-customer-tart-lifetime-preserved-v1 ] && [ "$(observed phase)" = held ] && [ "$(observed nonce)" = "$factoryNonce" ] && [ "$(observed guardianPid)" = "$factoryGuardian" ] && [ "$(observed tartPid)" = "$(ack preservation.tartPid)" ] && [ "$(observed uid)" = "$(/usr/bin/id -u)" ] && [ "$(observed sessionId)" = "$(ack preservation.sessionId)" ] && [ "$(observed vmId)" = "$factoryVm" ] && [ "$(observed configurationSha256)" = "$factoryConfig" ] && [ "$(observed sourceCommit)" = "$source" ] && [ "$(observed version)" = "$version" ] || fail 'Original native hold differs from the actual signed candidate'
 if [ "$factoryProof" = first ]; then factoryProof=$(hash "$stage/factory-observed.json"); else [ "$(hash "$stage/factory-observed.json")" = "$factoryProof" ] || fail 'Original native VM occurrence changed during installation'; fi
}
preserve(){ if [ -n "$enrollmentHash" ]; then [ "$(hash "$enrollment")" = "$enrollmentHash" ] && [ "$(CDPATH= cd -P "$aliasDirectory" && /bin/pwd -P)" = "$vmDirectory" ] && [ "$(hash "$vmConfig")" = "$vmHash" ] || fail 'Original enrollment/VM changed; review retained installation'; fi; factoryInspect; }
quiesce(){
 expectedExecutable="$target/Contents/MacOS/$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "$target/Contents/Info.plist")"
 if ! /bin/ps -axo comm= | /usr/bin/grep -F "$target/Contents/MacOS/" >/dev/null; then [ "$currentFactory" = 0 ] || fail 'Running original factory owner required'; return; fi
 [ -n "$enrollmentHash" ] || [ "$currentFactory" = 1 ] || fail 'Running unadopted host must be closed before updating'
 /usr/bin/codesign --verify --deep --strict --all-architectures -R "$requirement" "$target" >/dev/null 2>&1 || fail 'Existing host publisher admission failed'
 oldSource=$(/usr/bin/plutil -extract sourceCommit raw -o - "$target/Contents/Resources/customer-host-entry.json")
 printf '%s' "$oldSource" | /usr/bin/grep -Eq '^[a-f0-9]{40}$' || fail 'Existing installed source required'
 descriptor="$HOME/Library/Application Support/Aglit Customer Host/managed-update-owner.json"
 descriptorParent=$(/usr/bin/dirname "$descriptor")
 [ -d "$descriptorParent" ] && [ ! -L "$descriptorParent" ] && [ "$(/usr/bin/stat -f %u "$descriptorParent")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$descriptorParent")" = 700 ] || fail 'Private live update owner unavailable'
 [ -f "$descriptor" ] && [ ! -L "$descriptor" ] && [ "$(/usr/bin/stat -f %u "$descriptor")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$descriptor")" = 600 ] && [ "$(/usr/bin/stat -f %l "$descriptor")" = 1 ] && [ "$(/usr/bin/stat -f %z "$descriptor")" -le 4096 ] || fail 'Private update owner required'
 descriptorHash=$(hash "$descriptor")
 ownerKeys=$(/usr/bin/plutil -convert xml1 -o - "$descriptor" 2>/dev/null | /usr/bin/awk '/<key>/{gsub(/.*<key>|<\/key>.*/,"");print}' | /usr/bin/sort | /usr/bin/tr '\n' ',')
 if [ "$currentFactory" = 1 ]; then expectedOwnerKeys='capability,endpoint,executable,installedSource,instanceId,kind,mode,owner,pid,uid,'; else expectedOwnerKeys='capability,endpoint,executable,installedSource,instanceId,kind,owner,pid,uid,'; fi
 [ "$ownerKeys" = "$expectedOwnerKeys" ] || fail 'Closed native update owner required'
 ownerKey(){ /usr/bin/plutil -extract "$1" raw -o - "$descriptor" 2>/dev/null; }
 [ "$(ownerKey kind)" = aglit-host-update-owner-v1 ] && [ "$(ownerKey installedSource)" = "$oldSource" ] && [ "$(ownerKey executable)" = "$expectedExecutable" ] && [ "$(ownerKey owner.uid)" = "$(/usr/bin/id -u)" ] || fail 'Original installed update owner required'
 if [ "$currentFactory" = 1 ]; then [ "$(ownerKey mode)" = factory-customer ] || fail 'Actual factory update owner required'; fi
 pid=$(ownerKey pid); unset aglit_update_capability; aglit_update_capability=$(ownerKey capability); instance=$(ownerKey instanceId); endpoint=$(ownerKey endpoint)
 printf '%s' "$pid" | /usr/bin/grep -Eq '^[1-9][0-9]{0,8}$' || fail 'Live native host process required'
 printf '%s' "$aglit_update_capability" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Private update capability required'
 printf '%s' "$instance" | /usr/bin/grep -Eq '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' || fail 'Native host instance required'
 printf '%s' "$endpoint" | /usr/bin/grep -Eq '^/private/tmp/aglit-host-update-[A-Za-z0-9_-]{6,64}/owner\.sock$' || fail 'Fixed private native update endpoint required'
 endpointParent=$(/usr/bin/dirname "$endpoint")
 [ -S "$endpoint" ] && [ ! -L "$endpoint" ] && [ "$(/usr/bin/stat -f %u "$endpoint")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$endpoint")" = 600 ] && [ "$(/usr/bin/stat -f %u "$endpointParent")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$endpointParent")" = 700 ] && [ ! -L "$endpointParent" ] || fail 'Private native update socket required'
 processUid=$(/bin/ps -p "$pid" -o uid= | /usr/bin/tr -d ' ')
 processExecutable=$(/bin/ps -p "$pid" -o comm= | /usr/bin/sed 's/^ *//')
 processBirth=$(/bin/ps -p "$pid" -o lstart=)
 [ "$processUid" = "$(/usr/bin/id -u)" ] && [ "$processExecutable" = "$expectedExecutable" ] && [ -n "$processBirth" ] && [ "$(hash "$descriptor")" = "$descriptorHash" ] || fail 'Actual installed process binding changed'
 request=$(/usr/bin/uuidgen | /usr/bin/tr '[:upper:]' '[:lower:]')
 # printf is a shell builtin: the capability travels only through private stdin.
 if [ "$currentFactory" = 1 ]; then
  printf '{"action":"prepare-update","capability":"%s","installedSource":"%s","instanceId":"%s","requestId":"%s","nextSourceCommit":"%s","nextVersion":"%s"}\n' "$aglit_update_capability" "$oldSource" "$instance" "$request" "$source" "$version"
 else
  printf '{"action":"prepare-update","capability":"%s","installedSource":"%s","instanceId":"%s","requestId":"%s"}\n' "$aglit_update_capability" "$oldSource" "$instance" "$request"
 fi | /usr/bin/nc -w "$([ "$currentFactory" = 1 ] && printf 90 || printf 20)" -U "$endpoint" | /bin/dd bs=1 count=4097 2>/dev/null > "$stage/update-ack.json" || fail 'Native host did not prepare update'
 unset aglit_update_capability
 [ "$(/usr/bin/stat -f %z "$stage/update-ack.json")" -le 4096 ] || fail 'Bounded native acknowledgement required'
 ackKeys=$(/usr/bin/plutil -convert xml1 -o - "$stage/update-ack.json" 2>/dev/null | /usr/bin/awk '/<key>/{gsub(/.*<key>|<\/key>.*/,"");print}' | /usr/bin/sort | /usr/bin/tr '\n' ',')
 if [ "$currentFactory" = 1 ]; then expectedAckKeys='cloneDirectory,configurationSha256,endpoint,guardianPid,installedSource,instanceId,kind,kind,mode,nextSourceCommit,nextVersion,pid,preservation,requestId,sessionId,status,tartPid,vmId,'; else expectedAckKeys='installedSource,instanceId,kind,pid,requestId,status,'; fi
 [ "$ackKeys" = "$expectedAckKeys" ] || fail 'Closed native update acknowledgement required'
 ack(){ /usr/bin/plutil -extract "$1" raw -o - "$stage/update-ack.json" 2>/dev/null; }
 [ "$(ack kind)" = aglit-host-update-ack-v1 ] && [ "$(ack status)" = quiescent ] && [ "$(ack installedSource)" = "$oldSource" ] && [ "$(ack instanceId)" = "$instance" ] && [ "$(ack requestId)" = "$request" ] && [ "$(ack pid)" = "$pid" ] || fail 'Native quiescence was not acknowledged'
 if [ "$currentFactory" = 1 ]; then
  [ "$(ack mode)" = factory-customer ] && [ "$(ack preservation.kind)" = aglit-customer-tart-update-preservation-v1 ] && [ "$(ack preservation.nextSourceCommit)" = "$source" ] && [ "$(ack preservation.nextVersion)" = "$version" ] || fail 'Actual native update arm required'
  factoryGuardian=$(ack preservation.guardianPid); factoryVm=$(ack preservation.vmId); factoryConfig=$(ack preservation.configurationSha256); factoryEndpoint=$(ack preservation.endpoint)
  printf '%s' "$factoryGuardian" | /usr/bin/grep -Eq '^[1-9][0-9]{0,9}$' || fail 'Native guardian required'
  printf '%s' "$factoryVm" | /usr/bin/grep -Eq '^aglit-[a-f0-9-]{36}$' || fail 'Original factory VM required'
  printf '%s' "$factoryConfig" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Original factory configuration required'
  printf '%s' "$factoryEndpoint" | /usr/bin/grep -Eq '^/private/tmp/aglit-tart-update-[A-Za-z0-9_-]+/owner\.sock$' || fail 'Fixed native preservation endpoint required'
  factoryHelper="$target/Contents/Resources/customer-tart-lifetime"
  factoryHelperHash=$(/usr/bin/plutil -extract lifetimeHelper.sha256 raw -o - "$target/Contents/Resources/customer-mac-factory.json")
  printf '%s' "$factoryHelperHash" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Sealed original native helper required'
  factoryNonce=$(/usr/bin/openssl rand -hex 32);factoryProof=first
  factoryInspect
 fi
 remaining=20
 while [ "$remaining" -gt 0 ]; do
  now=$(/bin/ps -p "$pid" -o lstart= || :)
  if [ "$now" != "$processBirth" ]; then break; fi
  remaining=$((remaining-1)); /bin/sleep 1
 done
 [ "$remaining" -gt 0 ] || fail 'Original host process did not exit; update stopped'
 remaining=20
 while /bin/ps -axo comm= | /usr/bin/grep -F "$target/Contents/MacOS/" >/dev/null; do
  [ "$remaining" -gt 0 ] || fail 'Original host children did not exit; update stopped'
  remaining=$((remaining-1)); /bin/sleep 1
 done
 preserve
}

emit(){
 printf '{"kind":"aglit-shared-host-controller-install-v1","platform":"mac","checkedAt":%s,"sourceCommit":"%s","installerSha256":"%s","installedVersion":"%s","nativeSignatureAdmitted":"notarized-developer-id","hostEntryAdmitted":true,"enrollmentPreserved":true,"vmPreserved":true,"guestRuntimeModified":false,"desktopVerified":false,"modelAccountsVerified":false,"enrolledDeviceId":%s,"enrolledPublicKeyFingerprint":%s}\n' "$(($(/bin/date +%s)*1000))" "$source" "$expected" "$version" "$enrolledDevice" "$enrolledKey"
}
if [ "$verifyOnly" = 1 ]; then [ "$currentFactory" = 0 ] || fail 'Factory native preservation requires its live private handoff'; admit "$target"; preserve; emit; exit 0; fi
/usr/bin/hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$installer" >/dev/null
mounted=1
candidate="$mount/Aglit AI.app"

admit "$candidate"
candidateBytes=$(host_storage allowance "$candidate") || fail 'Mounted app allocation allowance unavailable'
host_storage admit "$parent" "$candidateBytes" || fail 'Host installer storage admission refused before app copy'
/usr/bin/ditto "$candidate" "$stage/candidate.app"
admit "$stage/candidate.app"
if [ -e "$target" ]; then quiesce; fi
[ "$(hash "$installer")" = "$expected" ] || fail 'Installer changed during preparation'
if [ -e "$target" ]; then
 [ -d "$target" ] || fail 'Existing non-controller app preserved'
 case "$(/usr/bin/plutil -extract kind raw -o - "$target/Contents/Resources/customer-host-entry.json")" in
  aglit-customer-controller-entry-v1) ;;
  aglit-customer-controller-entry-v2) [ "$flavor" != managed-existing-vm ] && [ "$(/usr/bin/plutil -extract setupSource raw -o - "$target/Contents/Resources/customer-host-entry.json")" = official-vendor-image ] || fail 'Existing non-controller app preserved' ;;
  *) fail 'Existing non-controller app preserved' ;;
 esac
 /bin/mv "$target" "$stage/previous.app"; moved=1
 if [ "$currentFactory" = 1 ]; then factoryHelper="$stage/previous.app/Contents/Resources/customer-tart-lifetime"; fi
fi
/bin/mv "$stage/candidate.app" "$target"; installed=1
admit "$target"
preserve
if [ "$launch" = 1 ]; then
 # The admitted app reopens its original private profile and reads its existing
 # release-channel preference. Do not override that selection or request a new instance.
 [ "$(/usr/bin/stat -f %u "$target")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/plutil -extract uid raw -o - "$enrollment")" = "$(/usr/bin/id -u)" ] || fail 'Original native launch owner required'
 /bin/ps -axww -o comm= > "$stage/launch-processes.txt" || fail 'Native launch process inventory unavailable'
 [ "$(/usr/bin/stat -f %z "$stage/launch-processes.txt")" -le 1048576 ] || fail 'Bounded native launch inventory required'
 if /usr/bin/grep -F "$target/Contents/" "$stage/launch-processes.txt" >/dev/null; then
  fail 'Installed host process already running; launch held'
 else [ "$?" = 1 ] || fail 'Native launch process inventory unreadable'; fi
 /usr/bin/open "$target" || fail 'Native Host launch request failed; installed app retained'
 preserve
fi
# The handoff, installed publisher/source admission and preserving checks are
# complete. Cleanup never converts this known successful install into a retry.
if ! host_storage retire "$stage" "$target" "$source" "$expected"; then
 printf 'Host installation succeeded; inactive app retirement deferred for exact reconciliation in %s\n' "$stage" >&2
fi
emit
