/* Native startup boundary: no CLR/interpreter/ambient environment precedes cleanup.
 * Built/admitted only by the authorized native Windows packaging owner. */
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <wincrypt.h>
#include <wchar.h>
#include <stdio.h>

static const wchar_t ROOT[]=L"C:\\ProgramData\\Aglit AI Host Controller\\managed\\vm-inspection-broker";
static const wchar_t EXE[]=L"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
static HANDLE hold(const wchar_t *path,BOOL directory) {
 HANDLE h=CreateFileW(path,GENERIC_READ,FILE_SHARE_READ,NULL,OPEN_EXISTING,
  FILE_FLAG_OPEN_REPARSE_POINT|(directory?FILE_FLAG_BACKUP_SEMANTICS:0),NULL);
 BY_HANDLE_FILE_INFORMATION i;wchar_t actual[4096],expected[4096];DWORD length;
 if(h==INVALID_HANDLE_VALUE)return INVALID_HANDLE_VALUE;
 _snwprintf_s(expected,4096,_TRUNCATE,L"\\\\?\\%ls",path);
 length=GetFinalPathNameByHandleW(h,actual,4096,0);
 if(!GetFileInformationByHandle(h,&i)||(i.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT)||
  !!(i.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)!=!!directory||(!directory&&i.nNumberOfLinks!=1)||
  !length||length>=4096||_wcsicmp(actual,expected)) {
  CloseHandle(h);return INVALID_HANDLE_VALUE;
 }
 return h;
}
int wmain(int argc,wchar_t **argv) {
 wchar_t self[4096],expected[4096],helper[4096],plan[4096],temp[4096];
 HANDLE held[5]={INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE};
 PROCESS_INFORMATION child={0};STARTUPINFOW startup={0};startup.cb=(DWORD)sizeof(startup);
 wchar_t *script=NULL,*base64=NULL,*command=NULL,*environment=NULL;DWORD size=0,code=1;BOOL started=FALSE;
 if(argc!=2||wcslen(argv[1])!=64)return 2;
 for(unsigned i=0;i<64;i++)if(!((argv[1][i]>=L'0'&&argv[1][i]<=L'9')||(argv[1][i]>=L'a'&&argv[1][i]<=L'f')))return 2;
 _snwprintf_s(expected,4096,_TRUNCATE,L"%ls\\launcher.exe",ROOT);
 DWORD selfLength=GetModuleFileNameW(NULL,self,4096);if(!selfLength||selfLength>=4096||_wcsicmp(self,expected))return 3;
 _snwprintf_s(helper,4096,_TRUNCATE,L"%ls\\broker.ps1",ROOT);
 _snwprintf_s(plan,4096,_TRUNCATE,L"%ls\\plan.json",ROOT);
 _snwprintf_s(temp,4096,_TRUNCATE,L"%ls\\compiler-temp",ROOT);
 DWORD heldErrors[5];
 held[0]=hold(ROOT,TRUE);heldErrors[0]=GetLastError();held[1]=hold(self,FALSE);heldErrors[1]=GetLastError();
 held[2]=hold(helper,FALSE);heldErrors[2]=GetLastError();held[3]=hold(plan,FALSE);heldErrors[3]=GetLastError();
 held[4]=hold(temp,TRUE);heldErrors[4]=GetLastError();
 for(unsigned i=0;i<5;i++)if(held[i]==INVALID_HANDLE_VALUE){code=10+i;SetLastError(heldErrors[i]);goto done;}
 /* Fixed bootstrap reads frozen bytes before executing the reviewed helper.
  * No caller-selected code, path, mode or VM is accepted. */
 code=20;SetLastError(ERROR_SUCCESS);script=HeapAlloc(GetProcessHeap(),HEAP_ZERO_MEMORY,32768*sizeof(wchar_t));if(!script)goto done;
 if(_snwprintf_s(script,32768,_TRUNCATE,
  L"$ErrorActionPreference='Stop';try{$root='%ls';$plan=Join-Path $root 'plan.json';$helper=Join-Path $root 'broker.ps1';"
  L"$ps=[IO.File]::Open($plan,'Open','Read','Read');$hs=[IO.File]::Open($helper,'Open','Read','Read');"
  L"try{$h=[Security.Cryptography.SHA256]::Create();try{"
  L"if($ps.Length-lt 1-or$ps.Length-gt 16384-or$hs.Length-lt 1-or$hs.Length-gt 65536){throw 'Bounded source required'};"
  L"$m=[IO.MemoryStream]::new();try{$ps.CopyTo($m);$pb=$m.ToArray()}finally{$m.Dispose()};"
  L"if(([BitConverter]::ToString($h.ComputeHash($pb))).Replace('-','').ToLowerInvariant()-cne'%ls'){throw 'Frozen plan required'};"
  L"$p=[Text.Encoding]::UTF8.GetString($pb)|ConvertFrom-Json;"
  L"$m=[IO.MemoryStream]::new();try{$hs.CopyTo($m);$hb=$m.ToArray()}finally{$m.Dispose()};"
  L"if(([BitConverter]::ToString($h.ComputeHash($hb))).Replace('-','').ToLowerInvariant()-cne$p.helperSha256){throw 'Frozen source required'};"
  L"&([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($hb))) -Mode Serve -PlanFile $plan -PlanSha256 '%ls' -FrozenSourcePath $helper"
  L"}finally{$h.Dispose()}}finally{$ps.Dispose();$hs.Dispose()}}catch{"
  L"$line=[int]$_.InvocationInfo.ScriptLineNumber;if($_.ScriptStackTrace -match ': line ([0-9]{1,5})'){$line=[int]$Matches[1]};"
  L"exit (0x76000000 -bor (([Math]::Min(65535,[Math]::Max(0,$line))) -shl 8) -bor ($_.Exception.HResult -band 255))}",ROOT,argv[1],argv[1])<0)goto done;
 code=21;SetLastError(ERROR_SUCCESS);if(!CryptBinaryToStringW((BYTE*)script,(DWORD)(wcslen(script)*sizeof(wchar_t)),CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,NULL,&size))goto done;
 code=22;SetLastError(ERROR_SUCCESS);base64=HeapAlloc(GetProcessHeap(),0,size*sizeof(wchar_t));if(!base64)goto done;
 code=23;SetLastError(ERROR_SUCCESS);if(!CryptBinaryToStringW((BYTE*)script,(DWORD)(wcslen(script)*sizeof(wchar_t)),CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,base64,&size))goto done;
 code=24;SetLastError(ERROR_SUCCESS);command=HeapAlloc(GetProcessHeap(),HEAP_ZERO_MEMORY,32768*sizeof(wchar_t));if(!command)goto done;
 if(_snwprintf_s(command,32768,_TRUNCATE,L"\"%ls\" -NoLogo -NoProfile -NonInteractive -EncodedCommand %ls",EXE,base64)<0)goto done;
 /* Sorted case-insensitively; every entry is literal, with a final extra NUL.
  * The compiler temp directory has BA/SYSTEM write access and OWNER_RIGHTS
  * read-only inheritance, so same-SID file ownership cannot restore write-DACL. */
 code=25;SetLastError(ERROR_SUCCESS);environment=HeapAlloc(GetProcessHeap(),HEAP_ZERO_MEMORY,16384*sizeof(wchar_t));if(!environment)goto done;
 {wchar_t *at=environment;const wchar_t *fixed[]={
  L"ComSpec=C:\\Windows\\System32\\cmd.exe",L"PATH=C:\\Windows\\System32",
  L"PSModulePath=C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",L"SystemRoot=C:\\Windows",NULL};
  for(unsigned i=0;fixed[i];i++){wcscpy_s(at,(size_t)(16384-(at-environment)),fixed[i]);at+=wcslen(at)+1;}
  int n=_snwprintf_s(at,(size_t)(16384-(at-environment)),_TRUNCATE,L"TEMP=%ls",temp);if(n<0)goto done;at+=n+1;
  n=_snwprintf_s(at,(size_t)(16384-(at-environment)),_TRUNCATE,L"TMP=%ls",temp);if(n<0)goto done;at+=n+1;
  wcscpy_s(at,(size_t)(16384-(at-environment)),L"WINDIR=C:\\Windows");at+=wcslen(at)+1;*at=0;
 }
 code=28;SetLastError(ERROR_SUCCESS);if(!SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32))goto done;
 code=29;SetLastError(ERROR_SUCCESS);if(!CreateProcessW(EXE,command,NULL,NULL,FALSE,CREATE_UNICODE_ENVIRONMENT|CREATE_NO_WINDOW,
  environment,ROOT,&startup,&child))goto done;
 started=TRUE;CloseHandle(child.hThread);child.hThread=NULL;
 if(WaitForSingleObject(child.hProcess,INFINITE)!=WAIT_OBJECT_0||!GetExitCodeProcess(child.hProcess,&code))code=1;
done:
 /* Task exit only: A6 | phase | Win32 low16. Holds=10..14, script=20,
  * Crypt/alloc=21..25, DLL policy=28, process=29. Child status is unchanged.
  * No path, scope, credential or command is emitted. */
 if(!started&&code>=10)code=0xA6000000u|((code&0xffu)<<16)|(GetLastError()&0xffffu);
 if(started)CloseHandle(child.hProcess);
 for(unsigned i=0;i<5;i++)if(held[i]!=INVALID_HANDLE_VALUE)CloseHandle(held[i]);
 if(script)HeapFree(GetProcessHeap(),0,script);if(base64)HeapFree(GetProcessHeap(),0,base64);
 if(command)HeapFree(GetProcessHeap(),0,command);if(environment)HeapFree(GetProcessHeap(),0,environment);
 return (int)code;
}
